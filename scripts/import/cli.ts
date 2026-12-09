// Faz 6 / B2 — acente sahibinin çalıştırdığı içe aktarma komutu.
//
//   node scripts/import/cli.ts plan      --source x.csv --mapping m.json --agency <id> --actor <owner e-posta> [hedef] [--report r.json]
//   node scripts/import/cli.ts commit    ...plan ile aynı...  --plan <plan_sha256> [--chunk-size 25] [--max-writes-per-day 40000] [--retry-failed]
//   node scripts/import/cli.ts reconcile --agency <id> --batch <batch id> [hedef]
//
// Hedef: --database <ad> (varsayılan DB) ve --local [--persist-to dizin] | --remote --confirm-remote <ad>; isteğe bağlı --env, --config.
// Çıktıda ve raporda ad, telefon, e-posta veya poliçe numarası yer almaz; yalnız satır no, karar ve neden kodları.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { batchIdFor, commitPlan, reconcile } from './commit.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { wranglerImportDb, type ImportDb } from './db.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { buildPlan, resolveContext, type ImportPlan } from './plan.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { ImportSourceError, mapRows, mappingSchema, parseCsv, sha256Hex } from './source.ts';

const USAGE =
  'Kullanım: node scripts/import/cli.ts <plan|commit|reconcile> [seçenekler] (ayrıntı dosya başında)';

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function openDb(values: Record<string, string | boolean | undefined>): ImportDb {
  const database = (values.database as string | undefined) ?? 'DB';
  const remote = values.remote === true;
  if (remote === (values.local === true))
    fail('--local veya --remote seçeneklerinden tam olarak biri gerekli.');
  if (remote && values['confirm-remote'] !== database)
    fail(
      `Uzak D1'e yazmak için --confirm-remote ${database} ile veritabanı adını açıkça tekrarlayın.`,
    );
  return wranglerImportDb({
    database,
    mode: remote ? 'remote' : 'local',
    env: values.env as string | undefined,
    config: values.config as string | undefined,
    persistTo: values['persist-to'] as string | undefined,
  });
}

async function loadPlan(
  db: ImportDb,
  values: Record<string, string | boolean | undefined>,
): Promise<ImportPlan> {
  for (const k of ['source', 'mapping', 'agency', 'actor'] as const)
    if (typeof values[k] !== 'string') fail(`--${k} gerekli.`);
  const bytes = readFileSync(resolve(values.source as string));
  const mapping = mappingSchema.parse(
    JSON.parse(readFileSync(resolve(values.mapping as string), 'utf8')),
  );
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const { rows, missing } = mapRows(parseCsv(text, mapping.delimiter), mapping);
  if (missing.length) fail(`Kaynakta bulunamayan eşlenmiş sütunlar: ${missing.join(', ')}`);
  if (!rows.length) fail('Kaynakta veri satırı yok.');
  const context = await resolveContext(db, values.agency as string, values.actor as string);
  return buildPlan(db, context, mapping, sha256Hex(bytes), rows);
}

function summary(plan: ImportPlan) {
  return {
    batchId: batchIdFor(plan),
    planSha256: plan.planSha256,
    sourceSha256: plan.sourceSha256,
    mappingVersion: plan.mappingVersion,
    sourceNamespace: plan.sourceNamespace,
    expected: plan.expected,
  };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    strict: true,
    options: {
      source: { type: 'string' },
      mapping: { type: 'string' },
      agency: { type: 'string' },
      actor: { type: 'string' },
      plan: { type: 'string' },
      batch: { type: 'string' },
      report: { type: 'string' },
      database: { type: 'string' },
      env: { type: 'string' },
      config: { type: 'string' },
      'persist-to': { type: 'string' },
      local: { type: 'boolean' },
      remote: { type: 'boolean' },
      'confirm-remote': { type: 'string' },
      'chunk-size': { type: 'string' },
      'max-writes-per-day': { type: 'string' },
      'retry-failed': { type: 'boolean' },
    },
  });
  const db = openDb(values);

  if (command === 'plan') {
    const plan = await loadPlan(db, values);
    const out = summary(plan);
    const [existing] = await db.all<{ status: string }>(
      `SELECT status FROM import_batches WHERE agency_id=? AND id=?`,
      [plan.context.agencyId, out.batchId],
    );
    process.stdout.write(
      `${JSON.stringify({ ...out, existingBatchStatus: existing?.status ?? null }, null, 2)}\n`,
    );
    if (typeof values.report === 'string')
      writeFileSync(
        resolve(values.report),
        JSON.stringify(
          {
            ...out,
            rows: plan.rows.map((r) => ({
              rowNo: r.rowNo,
              decision: r.decision,
              reasons: r.reasons,
            })),
          },
          null,
          2,
        ),
      );
    return;
  }

  if (command === 'commit') {
    if (typeof values.plan !== 'string')
      fail('--plan <plan_sha256> gerekli: önce "plan" çıktısını inceleyin.');
    const plan = await loadPlan(db, values);
    if (plan.planSha256 !== values.plan)
      fail(
        `Plan değişti (beklenen ${values.plan}, güncel ${plan.planSha256}). "plan" komutunu yeniden çalıştırıp inceleyin.`,
        3,
      );
    const toInt = (v: unknown, name: string) => {
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n < 1) fail(`--${name} pozitif tam sayı olmalı.`);
      return n;
    };
    const result = await commitPlan(db, plan, {
      chunkSize: toInt(values['chunk-size'], 'chunk-size'),
      maxRowsWrittenPerDay: toInt(values['max-writes-per-day'], 'max-writes-per-day'),
      retryFailed: values['retry-failed'] === true,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.pending || result.failedThisRun ? 4 : 0;
    return;
  }

  if (command === 'reconcile') {
    if (typeof values.agency !== 'string' || typeof values.batch !== 'string')
      fail('--agency ve --batch gerekli.');
    const report = await reconcile(db, values.agency, values.batch);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.ok ? 0 : 5;
    return;
  }

  fail(USAGE);
}

main().catch((error: unknown) => {
  // Kaynak satırı içerebilecek ayrıntı basılmaz; yalnız hata türü/kodu.
  if (error instanceof ImportSourceError) fail(`Kaynak okunamadı: ${error.message}`);
  if (error instanceof Error && /^[A-Z][A-Z0-9_]+$/u.test(error.message)) fail(error.message);
  if (error instanceof Error && error.name === 'ZodError') fail('Eşleme dosyası geçersiz.');
  fail(`Beklenmeyen hata: ${error instanceof Error ? error.name : 'unknown'}`, 1);
});
