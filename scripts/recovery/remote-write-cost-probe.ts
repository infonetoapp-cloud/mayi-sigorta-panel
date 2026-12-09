// Y4 — Geçici EU D1'de gerçek satır yazımı ölçümü: toplu içe aktarma ve yenileme üretimi.
// Canlı veritabanına yazmaz; sentetik veri kullanır; çıktıya yalnız sayılar ve güvenli hata kodları
// yazılır. Geçici D1 her durumda silinir.
// Çalıştırma: node scripts/recovery/run-remote-write-cost-probe.mjs --confirm-disposable-remote
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { info, error as reportError } from 'node:console';
import { BACKUP_SOURCE } from '../../src/server/d1-backup/core';
import {
  RENEWAL_GENERATION_BATCH_SIZE,
  RENEWAL_GENERATION_TOUR_RESERVE,
  runScheduledRenewalGeneration,
} from '../../src/server/renewals/generation';
import { BACKGROUND_DAILY_WRITE_CAP, readWriteBudget } from '../../src/server/write-budget';
import { wranglerImportDb, type ImportDb } from '../import/db';
import { mapRows, mappingSchema, parseCsv, sha256Hex } from '../import/source';
import { buildPlan, resolveContext } from '../import/plan';
import {
  commitPlan,
  ESTIMATED_WRITES_PER_CHUNK,
  ESTIMATED_WRITES_PER_ROW,
  ESTIMATED_WRITES_PER_STAGED_ROW,
} from '../import/commit';
import { safeErrorCode } from './backup-source';

type Row = Record<string, unknown>;
const fail = (code: string): never => {
  throw new Error(code);
};
const ms = (from: number) => Math.round(performance.now() - from);

/** Sentetik poliçe sayısı: hesabın canlıyla ortak günlük 100.000 yazımından birkaç bin harcar. */
const POLICIES = 40;
/** Hesap genelindeki son 24 saatlik canlı yazımı bunun üstündeyse ölçüm başlamaz. */
const PRODUCTION_24H_WRITE_CEILING = 60_000;
const OWNER = 'owner@example.invalid';

const cli = resolve('node_modules/wrangler/bin/wrangler.js');
const childEnv: NodeJS.ProcessEnv = {
  ...process.env,
  CI: 'true',
  WRANGLER_SEND_METRICS: 'false',
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
};
delete childEnv.MAYI_BACKUP_READ_TOKEN;

const redact = (text: string) =>
  text
    .replace(/https?:\/\/\S+/gu, '[URL]')
    .replace(/'(?:[^']|'')*'/gu, "'?'")
    .replace(/\s+/gu, ' ')
    .slice(-400);

function wrangler(argv: string[], timeout = 180_000): string {
  const child = spawnSync(process.execPath, [cli, ...argv], {
    env: childEnv,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error) fail('WRANGLER_SPAWN_FAILED');
  if (child.status !== 0) {
    reportError(JSON.stringify({ wranglerFailure: redact(`${child.stdout}\n${child.stderr}`) }));
    fail('WRANGLER_OPERATION_FAILED');
  }
  return child.stdout;
}
const json = <T>(out: string): T => JSON.parse(out.slice(out.search(/[[{]/u))) as T;

interface Inventory {
  readonly uuid: string;
  readonly name: string;
  readonly jurisdiction?: string | null;
}
const inventory = () => json<Inventory[]>(wrangler(['d1', 'list', '--json']));

type RemoteResult = { success: boolean; results: Row[]; meta?: { rows_written?: number } };

/** D1 bağlama değerini SQL literal'ine çevirir (wrangler execute bağlanmış parametre almaz). */
function d1Literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number')
    return Number.isFinite(value) ? String(value) : fail('PROBE_NUMBER');
  if (typeof value === 'string')
    return value.includes('\u0000') ? fail('PROBE_NUL') : `'${value.replaceAll("'", "''")}'`;
  return fail('PROBE_BIND_TYPE');
}
function inlineD1(sql: string, params: readonly unknown[]) {
  let i = 0;
  const out = sql.replace(/\?/gu, () =>
    i < params.length ? d1Literal(params[i++]) : fail('PROBE_PARAM_COUNT'),
  );
  if (i !== params.length) fail('PROBE_PARAM_COUNT');
  return out.trim().replace(/;?$/u, ';');
}

/**
 * Uzak bağlama oturumu yerine wrangler d1 execute üzerinden çalışan küçük D1 bağdaştırıcısı.
 * `batch` tek komutta (tek işlem) gönderilir; her deyimin `meta.rows_written` değeri D1'in kendisidir.
 */
function cliD1(exec: (sql: string) => RemoteResult[]): D1Database {
  const statement = (sql: string, params: readonly unknown[] = []): D1PreparedStatement => {
    const one = () => {
      const out = exec(inlineD1(sql, params));
      if (out.length !== 1) fail('PROBE_RESULT_COUNT');
      return out[0]!;
    };
    return {
      bind: (...values: unknown[]) => statement(sql, values),
      run: async () => one(),
      all: async () => one(),
      first: async (column?: string) => {
        const row = one().results[0] ?? null;
        return column && row ? row[column] : row;
      },
      raw: async () => one().results.map((r) => Object.values(r)),
      toSql: () => inlineD1(sql, params),
    } as unknown as D1PreparedStatement;
  };
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const sql = statements
        .map((s) => (s as unknown as { toSql: () => string }).toSql())
        .join(String.fromCharCode(10));
      const out = exec(sql);
      if (out.length !== statements.length) fail('PROBE_BATCH_RESULT_COUNT');
      return out;
    },
  } as unknown as D1Database;
}

const istanbulDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
const addDays = (isoDate: string, days: number) => {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const trDate = (isoDate: string) => isoDate.split('-').reverse().join('.');

function seedSql(today: string) {
  const at = "'2026-01-01T00:00:00.000Z'";
  const exp = "'2099-01-01T00:00:00.000Z'";
  return `
    INSERT INTO agencies(id,status) VALUES('a','PROVISIONING');
    INSERT INTO users(id,status) VALUES('u-owner','INACTIVE');
    INSERT INTO agency_memberships(id,agency_id,user_id,type,status,invitation_email,invitation_expires_at)
      VALUES('m-owner','a','u-owner','OWNER','INVITED','${OWNER}',${exp});
    INSERT INTO auth_identities(id,user_id,issuer,subject,verified_email,status)
      VALUES('id-owner','u-owner','https://issuer.example.invalid','sub-owner','${OWNER}','ACTIVE');
    UPDATE users SET status='ACTIVE',version=version+1 WHERE id='u-owner';
    UPDATE agency_memberships SET status='ACTIVE',activated_at=${at},version=version+1,permission_version=permission_version+1 WHERE id='m-owner';
    UPDATE agencies SET status='ACTIVE',bootstrap_completed_at=${at},activated_at=${at},version=version+1 WHERE id='a';
    INSERT INTO insurers(id,agency_id,code,name) VALUES('i-orn','a','ORN','Örnek Sigorta');
    INSERT INTO insurance_branches(id,agency_id,code,name) VALUES('b-ksk','a','KASKO','Kasko');
    INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('p-ksk','a','i-orn','b-ksk','KSK','Kasko Paket');
    INSERT INTO payment_methods(id,agency_id,code,name) VALUES('pay','a','NAKIT','Nakit');
    INSERT INTO agency_settings(id,agency_id,default_insurer_id) VALUES('settings-a','a','i-orn');
    INSERT INTO renewal_generation_cursors(agency_id,last_successful_local_date,version)
      VALUES('a','${addDays(today, -4)}',1);`;
}

const mapping = mappingSchema.parse({
  mappingVersion: 'y4-probe-1',
  sourceNamespace: 'y4-probe',
  columns: {
    customerType: 'Müşteri Tipi',
    customerName: 'Ad Soyad / Unvan',
    customerExternalNo: 'Müşteri No',
    insurer: 'Sigorta Şirketi',
    branch: 'Branş',
    product: 'Ürün',
    paymentMethod: 'Ödeme',
    policyNumber: 'Poliçe No',
    startDate: 'Başlangıç',
    endDate: 'Bitiş',
    grossPremium: 'Brüt Prim',
    currency: 'Döviz',
  },
  defaults: { assigneeEmail: OWNER },
});

function syntheticCsv(today: string) {
  const end = addDays(today, 20);
  const start = addDays(end, -365);
  const header = [
    'Müşteri No',
    'Müşteri Tipi',
    'Ad Soyad / Unvan',
    'Sigorta Şirketi',
    'Branş',
    'Ürün',
    'Ödeme',
    'Poliçe No',
    'Başlangıç',
    'Bitiş',
    'Brüt Prim',
    'Döviz',
  ];
  const rows = Array.from({ length: POLICIES }, (_, i) =>
    [
      `SYN-M-${i + 1}`,
      'Bireysel',
      `Sentetik Kişi ${i + 1}`,
      'Örnek Sigorta',
      'Kasko',
      'KSK',
      'Nakit',
      `SYN-${String(i + 1).padStart(5, '0')}`,
      trDate(start),
      trDate(end),
      '1250,50',
      'TRY',
    ].join(';'),
  );
  return [header.join(';'), ...rows].join('\r\n') + '\r\n';
}

async function main() {
  if (!process.argv.includes('--confirm-disposable-remote'))
    fail('CONFIRM_DISPOSABLE_REMOTE_REQUIRED');
  const receipt: Record<string, unknown> = { probe: 'Y4_REMOTE_WRITE_COST', policies: POLICIES };
  const timings: Record<string, number> = {};
  const workDir = mkdtempSync(join(tmpdir(), 'mayi-y4-probe-'));
  let target: { name: string; uuid: string } | null = null;
  const started = performance.now();
  try {
    // 0) Güvenlik: canlının son 24 saatlik yazımı yüksekse hesabın ortak günlük sınırını zorlamayalım.
    receipt.failedStep = 'PRODUCTION_USAGE_READ';
    const prod = json<Row>(wrangler(['d1', 'info', BACKUP_SOURCE.databaseName, '--json']));
    const prodWrites = Number(prod.rows_written_24h ?? 0);
    receipt.production24hRowsWritten = prodWrites;
    if (!Number.isFinite(prodWrites) || prodWrites > PRODUCTION_24H_WRITE_CEILING)
      fail('PRODUCTION_WRITE_HEADROOM_LOW');

    // 1) Geçici hedef: yalnız yeni, adı probe önekli, canlı kimliğinden farklı EU D1.
    receipt.failedStep = 'CREATE';
    let t = performance.now();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/gu, '');
    const name = `mayi-y4-probe-${stamp}-${randomUUID().slice(0, 6)}`;
    if (inventory().some((db) => db.name === name)) fail('PROBE_NAME_TAKEN');
    wrangler(['d1', 'create', name, '--jurisdiction', 'eu']);
    const created = inventory().filter((db) => db.name === name);
    if (created.length !== 1) fail('PROBE_TARGET_NOT_FOUND');
    target = { name, uuid: created[0]!.uuid };
    if (
      target.uuid === BACKUP_SOURCE.databaseId ||
      target.name === BACKUP_SOURCE.databaseName ||
      !/^[a-f0-9-]{36}$/u.test(target.uuid)
    )
      fail('PRODUCTION_TARGET_FORBIDDEN');
    receipt.targetJurisdiction = created[0]!.jurisdiction ?? null;
    timings.createMs = ms(t);
    const config = join(workDir, 'probe.json');
    writeFileSync(
      config,
      JSON.stringify({
        name: 'mayi-y4-write-cost-probe',
        account_id: BACKUP_SOURCE.accountId,
        compatibility_date: '2026-09-01',
        d1_databases: [
          {
            binding: 'PROBE',
            database_name: target.name,
            database_id: target.uuid,
            migrations_dir: resolve('db/migrations'),
            remote: true,
          },
        ],
      }),
      { flag: 'wx', mode: 0o600 },
    );
    const remote = (sql: string): RemoteResult[] => {
      // Windows komut satırı ~32 KB: büyük gruplar dosyayla gönderilir.
      if (Buffer.byteLength(sql) <= 16 * 1024)
        return json<RemoteResult[]>(
          wrangler([
            'd1',
            'execute',
            'PROBE',
            '--remote',
            '--json',
            '--config',
            config,
            '--command',
            sql,
          ]),
        ).map((r) => (r.success ? r : fail('REMOTE_QUERY_FAILED')));
      const file = join(workDir, `batch-${randomUUID()}.sql`);
      writeFileSync(file, sql, { flag: 'wx', mode: 0o600 });
      try {
        receipt.largeBatchesViaFile = Number(receipt.largeBatchesViaFile ?? 0) + 1;
        return json<RemoteResult[]>(
          wrangler([
            'd1',
            'execute',
            'PROBE',
            '--remote',
            '--json',
            '--yes',
            '--config',
            config,
            '--file',
            file,
          ]),
        ).map((r) => (r.success ? r : fail('REMOTE_QUERY_FAILED')));
      } finally {
        rmSync(file, { force: true });
      }
    };
    const written = (out: ReturnType<typeof remote>) =>
      out.reduce((sum, r) => sum + (r.meta?.rows_written ?? 0), 0);

    // 2) Şema: migration'lar uygulanır (iki 0042 dosyası dahil).
    receipt.failedStep = 'MIGRATIONS';
    t = performance.now();
    wrangler(['d1', 'migrations', 'apply', 'PROBE', '--remote', '--config', config], 900_000);
    const [migrations] = remote('SELECT count(*) AS n FROM d1_migrations');
    receipt.migrationsApplied = migrations!.results[0]!.n;
    timings.migrationsMs = ms(t);

    // 3) Acente kurulumu ve kataloglar (sentetik).
    receipt.failedStep = 'SEED';
    const today = istanbulDate(new Date());
    receipt.seedRowsWritten = written(remote(seedSql(today)));

    // 4) Toplu içe aktarma: gerçek CLI kod yolu, uzak D1 bağdaştırıcısı.
    receipt.failedStep = 'IMPORT';
    t = performance.now();
    const base = wranglerImportDb({ database: 'PROBE', mode: 'remote', config });
    const calls: Array<number | null> = [];
    const db: ImportDb = {
      all: (sql, params) => base.all(sql, params),
      async run(statements) {
        const result = await base.run(statements);
        calls.push(result.rowsWritten);
        return result;
      },
    };
    const text = syntheticCsv(today);
    const { rows, missing } = mapRows(parseCsv(text, mapping.delimiter), mapping);
    if (missing.length) fail('PROBE_MAPPING_MISSING');
    const context = await resolveContext(db, 'a', OWNER);
    const plan = await buildPlan(db, context, mapping, sha256Hex(text), rows);
    const creates = plan.rows.filter((r) => r.decision === 'CREATE').length;
    if (creates !== POLICIES) fail(`PROBE_PLAN_UNEXPECTED_${creates}`);
    const committed = await commitPlan(db, plan, { chunkSize: 25 });
    const [importCheck] = remote(`SELECT
      (SELECT count(*) FROM policies) AS policies,
      (SELECT count(*) FROM customers) AS customers,
      (SELECT COALESCE(sum(rows_written),0) FROM import_runs) AS runRowsWritten,
      (SELECT COALESCE(sum(rows_written),0) FROM daily_write_budget WHERE source='IMPORT') AS ledgerImport`);
    const ic = importCheck!.results[0]!;
    const reported = calls.filter((n): n is number => n !== null);
    const actual = reported.reduce((a, b) => a + b, 0);
    receipt.import = {
      committed: committed.committedThisRun,
      failed: committed.failedThisRun,
      pending: committed.pending,
      policies: ic.policies,
      customers: ic.customers,
      writeCalls: calls.length,
      callsWithoutRowsWritten: calls.length - reported.length,
      reportedRowsWritten: actual,
      reportedPerPolicy: Math.round((actual / POLICIES) * 100) / 100,
      ledgerImport: ic.ledgerImport,
      estimatePerRow: ESTIMATED_WRITES_PER_ROW,
      estimatePerStagedRow: ESTIMATED_WRITES_PER_STAGED_ROW,
      estimatePerChunk: ESTIMATED_WRITES_PER_CHUNK,
    };
    timings.importMs = ms(t);

    // 5) Yenileme üretimi: Worker'daki kod yolu, CLI bağdaştırıcısıyla uzak D1 üzerinde.
    receipt.failedStep = 'GENERATION';
    t = performance.now();
    const binding = cliD1(remote);
    const tours: Array<{ created: number; rowsWritten: number }> = [];
    for (let i = 0; i < Math.ceil(POLICIES / RENEWAL_GENERATION_BATCH_SIZE) + 3; i++) {
      const r = await runScheduledRenewalGeneration(binding, i > 0);
      if (r.deferredForBudget) fail('PROBE_BUDGET_DEFERRED');
      if (r.rowsWritten === 0) break;
      tours.push({ created: r.createdCount, rowsWritten: r.rowsWritten });
    }
    const [genCheck] = remote(`SELECT
      (SELECT count(*) FROM renewal_opportunities) AS renewals,
      (SELECT count(*) FROM tasks) AS tasks,
      (SELECT count(*) FROM (SELECT expiring_policy_id FROM renewal_opportunities GROUP BY 1 HAVING count(*)>1)) AS duplicates,
      (SELECT COALESCE(sum(rows_written),0) FROM daily_write_budget WHERE source='RENEWAL_GENERATION') AS ledgerGeneration`);
    const gc = genCheck!.results[0]!;
    const productive = tours.filter((x) => x.created > 0);
    const createdTotal = productive.reduce((a, x) => a + x.created, 0);
    const productiveRows = productive.reduce((a, x) => a + x.rowsWritten, 0);
    const maxTour = Math.max(0, ...tours.map((x) => x.rowsWritten));
    const budget = await readWriteBudget(binding, new Date());
    receipt.generation = {
      tours: tours.length,
      perTourRowsWritten: tours.map((x) => x.rowsWritten),
      perTourCreated: tours.map((x) => x.created),
      renewals: gc.renewals,
      tasks: gc.tasks,
      duplicates: gc.duplicates,
      perRenewal: createdTotal ? Math.round((productiveRows / createdTotal) * 100) / 100 : null,
      maxTourRowsWritten: maxTour,
      reserve: RENEWAL_GENERATION_TOUR_RESERVE,
      reserveCovers: maxTour <= RENEWAL_GENERATION_TOUR_RESERVE,
      ledgerGeneration: gc.ledgerGeneration,
      ledgerTotalToday: budget.used,
    };
    // Gerçek tavanla günlük projeksiyon: tur ancak kalan bütçe rezervi karşılarsa başlar.
    if (maxTour > 0 && createdTotal > 0) {
      const toursPerDay = Math.min(
        1440,
        Math.floor((BACKGROUND_DAILY_WRITE_CAP - RENEWAL_GENERATION_TOUR_RESERVE) / maxTour) + 1,
      );
      const perTourRenewals = createdTotal / productive.length;
      receipt.projection = {
        renewalsPerDayAtCap: Math.floor(toursPerDay * perTourRenewals),
        daysFor15kSameDayRenewals: Math.ceil(15_000 / (toursPerDay * perTourRenewals)),
        importDaysFor15kPolicies:
          actual > 0
            ? Math.ceil((15_000 * (actual / POLICIES)) / BACKGROUND_DAILY_WRITE_CAP)
            : null,
      };
    }
    timings.generationMs = ms(t);
    delete receipt.failedStep;
    receipt.verdict =
      committed.committedThisRun === POLICIES &&
      gc.renewals === POLICIES &&
      gc.duplicates === 0 &&
      maxTour <= RENEWAL_GENERATION_TOUR_RESERVE
        ? 'MEASURED'
        : 'MEASURED_WITH_FINDINGS';
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    if (target) {
      const t = performance.now();
      try {
        wrangler(['d1', 'delete', target.name, '--skip-confirmation']);
      } catch {
        // Aşağıdaki envanter okuması sonucu belirler.
      }
      receipt.cleanup = inventory().some((db) => db.uuid === target!.uuid)
        ? 'STILL_PRESENT'
        : 'ABSENT';
      timings.cleanupMs = ms(t);
    }
    timings.totalMs = ms(started);
    receipt.timings = timings;
    info(JSON.stringify(receipt, null, 2));
  }
  if (receipt.cleanup !== 'ABSENT') process.exitCode = 1;
}

try {
  await main();
} catch (cause) {
  // Veri tamamen sentetik: maskelenmiş hata metni tanı için yazdırılır.
  reportError(
    JSON.stringify({
      code: safeErrorCode(cause, 'REMOTE_WRITE_COST_PROBE_FAILED'),
      detail: redact(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)),
      stack: cause instanceof Error ? redact(cause.stack ?? '').slice(-400) : undefined,
    }),
  );
  process.exitCode = 1;
}
