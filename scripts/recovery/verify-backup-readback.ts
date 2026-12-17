import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { info, error as reportError } from 'node:console';
import { prepareNativeD1Restore } from './prepare-native-restore';
import { verifyOperationalRecovery } from './operational-data-proof';
import { readLatestBackup, safeErrorCode } from './backup-source';

const args = new Set(process.argv.slice(2));
const restoration = args.has('--restore-in-memory');
const rehearsal = args.has('--rehearse-presence');
const agency = args.has('--rehearse-agency');

async function main() {
  if (
    (agency && rehearsal) ||
    ((agency || rehearsal) && (!restoration || !args.has('--daily'))) ||
    [...args].some(
      (arg) =>
        arg !== '--restore-in-memory' &&
        arg !== '--existing-read-profile' &&
        arg !== '--daily' &&
        arg !== '--rehearse-agency' &&
        arg !== '--rehearse-presence',
    )
  )
    throw new Error('CLI_ARGUMENTS_INVALID');
  const started = performance.now();
  const { summary, original, sourceAcceptance } = await readLatestBackup({
    daily: args.has('--daily'),
    existingReadProfile: args.has('--existing-read-profile'),
    download: restoration,
  });
  if (summary.status !== 'HEALTHY') {
    info(JSON.stringify(summary));
    process.exitCode = 1;
    return;
  }
  if (!restoration) {
    info(JSON.stringify(summary));
    return;
  }
  if (!original?.byteLength) throw new Error('BACKUP_RESTORE_EVIDENCE_MISSING');
  let local: DatabaseSync | undefined;
  try {
    const prepared = prepareNativeD1Restore(original, sourceAcceptance);
    const database = new DatabaseSync(':memory:', { allowExtension: false });
    local = database;
    local.exec('BEGIN;');
    local.exec(prepared.sql);
    local.exec('COMMIT;');
    if (
      local.prepare('PRAGMA foreign_key_check').all().length ||
      local.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
    )
      throw new Error('LOCAL_RESTORE_INTEGRITY_FAILED');
    await verifyOperationalRecovery((query) => database.prepare(query).all());
    const presence = rehearsal
      ? await (await import('./rehearse-presence')).rehearsePresence(database)
      : undefined;
    info(
      JSON.stringify({
        ...summary,
        presence,
        agency: agency
          ? await (await import('./rehearse-agency')).rehearseAgency(database)
          : undefined,
        localProof: 'SQLITE_SEALED',
        bytes: original.byteLength,
        elapsedMs: Math.round(performance.now() - started),
      }),
    );
  } finally {
    original.fill(0);
    local?.close();
  }
}

try {
  await main();
} catch (cause) {
  reportError(JSON.stringify({ code: safeErrorCode(cause, 'BACKUP_CHECK_FAILED') }));
  process.exitCode = 1;
}
