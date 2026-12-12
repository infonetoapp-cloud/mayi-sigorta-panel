// B1 — Son COMPLETE gece yedeğini ayrı, geçici bir EU D1'e geri yükler, doğrular ve siler.
// Canlı veritabanına yazmaz; çıktıya yalnız sayılar, özetler ve güvenli hata kodları yazılır.
// Çalıştırma: node scripts/recovery/run-remote-restore-drill.mjs --confirm-disposable-remote
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { info, error as reportError } from 'node:console';
import { BACKUP_SOURCE } from '../../src/server/d1-backup/core';
import { prepareNativeD1Restore } from './prepare-native-restore';
import { preparePhasedD1Restore } from './phased-d1-restore';
import { orderedD1Import } from './ordered-d1-import';
import { planDependencyOrderedRestore, type RestoreStep } from './dependency-ordered-restore';
import { verifyOperationalRecovery } from './operational-data-proof';
import { readLatestBackup, safeErrorCode } from './backup-source';

type Row = Record<string, unknown>;
const fail = (code: string): never => {
  throw new Error(code);
};
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ms = (from: number) => Math.round(performance.now() - from);

const args = process.argv.slice(2);

const cli = resolve('node_modules/wrangler/bin/wrangler.js');
const childEnv = (() => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_WRITE_LOGS: 'false',
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
  };
  // R2 okuma token'ı Wrangler'a geçmez; D1 işlemleri operatörün kendi Wrangler oturumuyla yapılır.
  delete env.MAYI_BACKUP_READ_TOKEN;
  return env;
})();

// SQL değerlerini işletim sisteminin işlem listesine veya hata günlüklerine taşımayın.
// Wrangler'ın dağıtım girişine son --command değerini yalnızca alt süreç içinde ekleyin.
const commandReader =
  'data:text/javascript,' +
  encodeURIComponent(
    'import {readFileSync} from "node:fs";process.argv.push(readFileSync(0,"utf8"));',
  );
function wrangler(argv: string[], timeout = 120_000): string {
  const command = argv.at(-2) === '--command' ? argv.at(-1) : undefined;
  const params =
    command === undefined
      ? [cli, ...argv]
      : [
          '--no-warnings',
          '--import',
          commandReader,
          resolve('node_modules/wrangler/wrangler-dist/cli.js'),
          ...argv.slice(0, -1),
        ];
  const child = spawnSync(process.execPath, params, {
    input: command,
    env: childEnv,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error) fail('WRANGLER_SPAWN_FAILED');
  if (child.status !== 0) fail('WRANGLER_OPERATION_FAILED');
  return child.stdout;
}

interface Inventory {
  readonly uuid: string;
  readonly name: string;
  readonly jurisdiction?: string | null;
}
const inventory = () => JSON.parse(wrangler(['d1', 'list', '--json'])) as Inventory[];

const SCHEMA_SQL = `SELECT type, count(*) AS n FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' GROUP BY type ORDER BY type`;
const TABLES_SQL = `SELECT name FROM sqlite_master WHERE type='table'
  AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`;
const LINK_SQL = `SELECT
  (SELECT count(*) FROM customers) AS customers,
  (SELECT count(*) FROM policies) AS policies,
  (SELECT count(*) FROM policies p LEFT JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id WHERE c.id IS NULL) AS orphanPolicies,
  (SELECT count(*) FROM renewal_opportunities) AS renewals,
  (SELECT count(*) FROM renewal_opportunities r LEFT JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.expiring_policy_id WHERE p.id IS NULL) AS orphanRenewals,
  (SELECT count(*) FROM tasks) AS tasks,
  (SELECT count(*) FROM tasks t LEFT JOIN customers c ON c.agency_id=t.agency_id AND c.id=t.customer_id WHERE c.id IS NULL) AS orphanTaskCustomers,
  (SELECT count(*) FROM tasks t LEFT JOIN renewal_opportunities r ON r.agency_id=t.agency_id AND r.id=t.renewal_id WHERE t.renewal_id IS NOT NULL AND r.id IS NULL) AS orphanTaskRenewals,
  (SELECT count(*) FROM tasks t JOIN renewal_opportunities r ON r.agency_id=t.agency_id AND r.id=t.renewal_id
     JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.expiring_policy_id
     JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id) AS fullChainTasks`;
const quoteIdent = (name: string) =>
  /^[A-Za-z0-9_]{1,64}$/u.test(name) ? `"${name}"` : fail('TABLE_NAME_INVALID');
// D1 bileşik SELECT terim sınırı düşük: UNION yerine tek satırda skaler alt sorgular.
const countsSql = (tables: readonly string[]) =>
  `SELECT ${tables.map((t) => `(SELECT count(*) FROM ${quoteIdent(t)}) AS ${quoteIdent(t)}`).join(', ')}`;
const rowCounts = (row: Row | undefined) =>
  Object.fromEntries(Object.entries(row ?? {}).map(([table, n]) => [table, Number(n)]));

/** Tablo içeriğinin sıraya bağlı olmayan özeti; satır verisi dışarı çıkmaz. */
function contentDigest(db: DatabaseSync, tables: readonly string[]) {
  const perTable: Record<string, string> = {};
  for (const table of tables) {
    const rows = db
      .prepare(`SELECT * FROM ${quoteIdent(table)}`)
      .all()
      .map((row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))))
      .sort();
    perTable[table] = sha(rows.join('\n'));
  }
  return { perTable, total: sha(JSON.stringify(perTable)) };
}

const asCounts = (rows: readonly Row[]) =>
  Object.fromEntries(rows.map((r) => [String(r.type), Number(r.n)]));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  if (args.length !== 1 || args[0] !== '--confirm-disposable-remote') fail('CLI_ARGUMENTS_INVALID');
  const started = performance.now();
  const timings: Record<string, number> = {};
  let t = performance.now();
  const latest = await readLatestBackup({
    daily: true,
    existingReadProfile: false,
    download: true,
  });
  timings.backupReadMs = ms(t);
  if (latest.summary.status !== 'HEALTHY' || !latest.original) fail('BACKUP_NOT_HEALTHY');
  const original = latest.original!;
  const workDir = mkdtempSync(join(tmpdir(), 'mayi-b1-drill-'));
  const local = new DatabaseSync(':memory:', { allowExtension: false });
  let exported: DatabaseSync | undefined;
  let target: { name: string; uuid: string } | undefined;
  const receipt: Record<string, unknown> = {
    format: 'MAYI_B1_REMOTE_RESTORE_DRILL_V1',
    generation: latest.summary.generation,
    exportAt: new Date(latest.summary.exportAt!).toISOString(),
    backupAgeMs: latest.summary.ageMs,
    compressedBytes: original.byteLength,
  };
  try {
    // 1) Yedek bütünlüğü ve beklenen durum: aynı kanonik çözücüyle bellekte.
    t = performance.now();
    const prepared = prepareNativeD1Restore(original, latest.sourceAcceptance);
    const pkg = preparePhasedD1Restore(original, latest.sourceAcceptance);
    local.exec('BEGIN;');
    local.exec(prepared.sql);
    local.exec('COMMIT;');
    if (local.prepare('PRAGMA foreign_key_check').all().length) fail('LOCAL_FK_FAILED');
    const tables = local
      .prepare(TABLES_SQL)
      .all()
      .map((r) => String(r.name));
    const expected = {
      schema: asCounts(local.prepare(SCHEMA_SQL).all()),
      rows: rowCounts(local.prepare(countsSql(tables)).get()),
      links: local.prepare(LINK_SQL).get(),
      migrations: local
        .prepare('SELECT name FROM d1_migrations ORDER BY id')
        .all()
        .map((r) => String(r.name)),
      content: contentDigest(local, tables),
    };
    // Uzak kaynak açılmadan önce: aynı adımlar D1 davranışıyla (dosya = anlık FK, toplu = ertelenmiş FK) yerelde.
    const [schemaPhase, , postPhase] = pkg.phases;
    const steps = planDependencyOrderedRestore(prepared.sql, schemaPhase!.sql);
    const rehearsal = new DatabaseSync(':memory:', { allowExtension: false });
    try {
      rehearsal.exec(schemaPhase!.sql);
      rehearsal.exec('PRAGMA foreign_keys=ON;');
      for (const step of steps) {
        if (step.kind === 'DEFERRED_BATCH') {
          rehearsal.exec('BEGIN;');
          rehearsal.exec(step.sql);
          rehearsal.exec('COMMIT;');
        } else rehearsal.exec(step.sql);
      }
      rehearsal.exec(postPhase!.sql);
      if (
        rehearsal.prepare('PRAGMA foreign_key_check').all().length ||
        contentDigest(rehearsal, tables).total !== expected.content.total
      )
        fail('LOCAL_REHEARSAL_FAILED');
    } finally {
      rehearsal.close();
    }
    timings.prepareMs = ms(t);
    receipt.sourceExportSha256 = pkg.sourceExportSha256;
    receipt.derivedRestoreSha256 = pkg.singleDerivedSha256;
    receipt.steps = steps.map((step: RestoreStep) => ({
      kind: step.kind,
      tables: step.tables.length,
      statements: step.statements,
      bytes: step.bytes,
    }));
    receipt.tables = tables.length;
    receipt.totalRows = Object.values(expected.rows).reduce((a, b) => a + b, 0);
    receipt.nonEmptyTables = Object.values(expected.rows).filter((n) => n > 0).length;
    receipt.schema = expected.schema;
    receipt.migrations = expected.migrations.length;
    receipt.lastMigration = expected.migrations.at(-1);
    receipt.both0042 =
      expected.migrations.includes('0042_renewal_internal_note.sql') &&
      expected.migrations.includes('0042_shared_customer_visibility.sql');

    // 2) Geçici hedef: yalnız yeni, adı drill önekli, canlı kimliğinden farklı EU D1.
    t = performance.now();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/gu, '');
    const name = `mayi-b1-drill-${stamp}-${randomUUID().slice(0, 6)}`;
    const before = inventory();
    if (
      !before.some(
        (db) =>
          db.uuid === BACKUP_SOURCE.databaseId &&
          db.name === BACKUP_SOURCE.databaseName &&
          db.jurisdiction === 'eu',
      )
    )
      fail('DRILL_ACCOUNT_MISMATCH');
    if (before.some((db) => db.name === name)) fail('DRILL_NAME_TAKEN');
    wrangler(['d1', 'create', name, '--jurisdiction', 'eu']);
    const created = inventory().filter((db) => db.name === name);
    if (created.length !== 1) fail('DRILL_TARGET_NOT_FOUND');
    const candidate = created[0]!;
    if (
      candidate.uuid === BACKUP_SOURCE.databaseId ||
      candidate.name === BACKUP_SOURCE.databaseName ||
      before.some((db) => db.uuid === candidate.uuid) ||
      !/^[a-f0-9-]{36}$/u.test(candidate.uuid)
    )
      fail('PRODUCTION_TARGET_FORBIDDEN');
    target = { name, uuid: candidate.uuid };
    if (candidate.jurisdiction !== 'eu') fail('DRILL_JURISDICTION_INVALID');
    timings.createMs = ms(t);
    receipt.targetJurisdiction = created[0]!.jurisdiction ?? null;
    const config = join(workDir, 'drill.json');
    writeFileSync(
      config,
      JSON.stringify({
        name: 'mayi-b1-restore-drill',
        account_id: BACKUP_SOURCE.accountId,
        compatibility_date: '2026-09-01',
        d1_databases: [{ binding: 'DRILL', database_name: target.name, database_id: target.uuid }],
      }),
      { flag: 'wx', mode: 0o600 },
    );
    const remote = (sql: string): Row[][] =>
      (
        JSON.parse(
          wrangler([
            'd1',
            'execute',
            'DRILL',
            '--remote',
            '--json',
            '--config',
            config,
            '--command',
            sql,
          ]),
        ) as Array<{ success: boolean; results: Row[] }>
      ).map((r) => (r.success ? r.results : fail('REMOTE_QUERY_FAILED')));

    // 3) Şema dosyası → bağımlılık sıralı veri adımları → tetikleyici/görünüm; her adımdan sonra FK okuması.
    const importFile = (label: string, sql: string) => {
      const file = join(workDir, `${label}.sql`);
      writeFileSync(file, sql, { flag: 'wx', mode: 0o600 });
      try {
        wrangler(
          ['d1', 'execute', 'DRILL', '--remote', '--yes', '--config', config, '--file', file],
          600_000,
        );
      } finally {
        rmSync(file, { force: true });
      }
    };
    const stepMs: number[] = [];
    const runs: Array<{ label: string; run: () => void }> = [
      { label: 'schema', run: () => importFile('schema', schemaPhase!.sql) },
      ...steps.map((step, i) => ({
        label: `data-${i + 1}-${step.kind}`,
        run: () =>
          step.kind === 'FILE' ? importFile(`data-${i + 1}`, step.sql) : void remote(step.sql),
      })),
      { label: 'post', run: () => importFile('post', postPhase!.sql) },
    ];
    for (const { label, run } of runs) {
      t = performance.now();
      try {
        run();
      } catch (cause) {
        receipt.failedStep = label;
        throw cause;
      }
      stepMs.push(ms(t));
      const [fk] = remote('PRAGMA foreign_key_check');
      if (fk!.length) {
        receipt.failedStep = label;
        fail('STEP_FK_FAILED');
      }
    }
    timings.importMs = stepMs.reduce((a, b) => a + b, 0);
    receipt.stepTimingsMs = stepMs;

    // 4) Uzak doğrulama: şema, satır sayıları, bağlar, migration listesi, FK.
    t = performance.now();
    receipt.failedStep = 'verify-schema';
    const [schemaRows] = remote(SCHEMA_SQL);
    receipt.failedStep = 'verify-counts';
    const [countRows] = remote(countsSql(tables));
    receipt.failedStep = 'verify-links';
    const [linkRows] = remote(LINK_SQL);
    receipt.failedStep = 'verify-migrations';
    const [migrationRows] = remote('SELECT name FROM d1_migrations ORDER BY id');
    receipt.failedStep = 'verify-fk';
    const [fkRows] = remote('PRAGMA foreign_key_check');
    receipt.failedStep = 'readback';
    const actual = {
      schema: asCounts(schemaRows!),
      rows: rowCounts(countRows![0]),
      links: linkRows![0],
      migrations: migrationRows!.map((r) => String(r.name)),
    };
    receipt.remote = {
      foreignKeyViolations: fkRows!.length,
      schemaExact: same(actual.schema, expected.schema),
      rowsExact: same(actual.rows, expected.rows),
      linksExact: same(actual.links, expected.links),
      migrationsExact: same(actual.migrations, expected.migrations),
    };
    receipt.links = actual.links;
    timings.remoteVerifyMs = ms(t);

    // 5) Geri okuma: uzak D1 dışa aktarılır, bellekte açılır, içerik özeti ve iş kuralları kontrol edilir.
    t = performance.now();
    const dump = join(workDir, 'readback.sql');
    try {
      wrangler(
        ['d1', 'export', 'DRILL', '--remote', '--config', config, '--output', dump],
        600_000,
      );
      const exportedSql = readFileSync(dump, 'utf8');
      exported = new DatabaseSync(':memory:', { allowExtension: false });
      exported.exec('BEGIN;');
      exported.exec(orderedD1Import(exportedSql));
      exported.exec('COMMIT;');
    } finally {
      rmSync(dump, { force: true });
    }
    const readback = exported!;
    const readbackContent = contentDigest(readback, tables);
    const mismatched = tables.filter(
      (table) => readbackContent.perTable[table] !== expected.content.perTable[table],
    );
    let operational = 'PASS';
    try {
      await verifyOperationalRecovery((query) => readback.prepare(query).all());
    } catch (cause) {
      operational = safeErrorCode(cause, 'OPERATIONAL_RECOVERY_INVALID');
    }
    receipt.readback = {
      contentExact: readbackContent.total === expected.content.total,
      mismatchedTables: mismatched,
      integrity: readback.prepare('PRAGMA integrity_check').get()?.integrity_check,
      foreignKeyViolations: readback.prepare('PRAGMA foreign_key_check').all().length,
      operational,
    };
    timings.readbackMs = ms(t);
    delete receipt.failedStep;
    timings.sealedReadyRtoMs = ms(started);

    const r = receipt.remote as Record<string, unknown>;
    const b = receipt.readback as Record<string, unknown>;
    receipt.verdict =
      r.foreignKeyViolations === 0 &&
      r.schemaExact &&
      r.rowsExact &&
      r.linksExact &&
      r.migrationsExact &&
      b.contentExact &&
      b.integrity === 'ok' &&
      b.foreignKeyViolations === 0 &&
      b.operational === 'PASS' &&
      receipt.both0042
        ? 'VERIFIED_SEALED'
        : 'FAILED';
  } finally {
    original.fill(0);
    local.close();
    exported?.close();
    rmSync(workDir, { recursive: true, force: true });
    // 6) Temizlik: geçici D1 her durumda silinir ve envanterde olmadığı doğrulanır.
    if (target) {
      const cleanupStarted = performance.now();
      try {
        const { name, uuid } = target;
        const current = inventory().filter((db) => db.name === name);
        if (current.length === 1 && current[0]!.uuid === uuid)
          wrangler(['d1', 'delete', name, '--skip-confirmation']);
      } catch {
        // Aşağıdaki envanter okuması sonucu belirler.
      }
      const remaining = inventory().filter((db) => db.uuid === target!.uuid).length;
      receipt.cleanup = remaining === 0 ? 'ABSENT' : 'STILL_PRESENT';
      timings.cleanupMs = ms(cleanupStarted);
    }
    receipt.timings = timings;
    receipt.localWorkFilesRemoved = true;
    info(JSON.stringify(receipt, null, 2));
  }
  if (receipt.verdict !== 'VERIFIED_SEALED' || receipt.cleanup !== 'ABSENT') process.exitCode = 1;
}

try {
  await main();
} catch (cause) {
  reportError(JSON.stringify({ code: safeErrorCode(cause, 'REMOTE_RESTORE_DRILL_FAILED') }));
  process.exitCode = 1;
}
