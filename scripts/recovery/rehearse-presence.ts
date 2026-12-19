import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { authSchemaHash, restoreSchemaFingerprint } from './local-auth-restore-proof';
import { restoreMigrationFiles } from './local-restore-proof';
import { verifyOperationalRecovery } from './operational-data-proof';

const file = '0048_customer_presence.sql';
export function checkSchema(
  db: DatabaseSync,
  version: '0047' | '0048' | '0049' | '0050' | '0051' | '0052' | '0053' | '0054',
) {
  const rows = db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name<>'sqlite_sequence' ORDER BY type,name",
    )
    .all() as Parameters<typeof authSchemaHash>[0];
  if (authSchemaHash(rows) !== restoreSchemaFingerprint(version))
    throw new Error('DRILL_SCHEMA_MISMATCH_' + version);
  const actual = db
    .prepare('SELECT name FROM d1_migrations ORDER BY id')
    .all()
    .map((r) => r.name);
  const expected = restoreMigrationFiles(version);
  // The first installation of 0042 applied the shared visibility file before internal notes.
  const deployed = [...expected];
  const i = expected.indexOf('0042_renewal_internal_note.sql');
  if (i < 0 || expected[i + 1] !== '0042_shared_customer_visibility.sql')
    throw new Error('DRILL_REFERENCE_INVALID');
  deployed.splice(i, 2, expected[i + 1]!, expected[i]!);
  if (
    ![expected, deployed].some(
      (h) => h.length === actual.length && h.every((name, k) => name === actual[k]),
    )
  )
    throw new Error('DRILL_HISTORY_MISMATCH');
  return rows.filter((r) => r.type === 'table' && r.name !== 'd1_migrations').map((r) => r.name);
}

function fingerprint(db: DatabaseSync, tables: string[]) {
  const hash = createHash('sha256');
  let count = 0;
  for (const table of tables) {
    if (!/^[a-z0-9_]+$/u.test(table)) throw new Error('DRILL_TABLE_INVALID');
    const query = db.prepare('SELECT * FROM "' + table + '"');
    query.setReadBigInts(true);
    const rows = query
      .all()
      .map((r) => JSON.stringify(r, (_, v) => (typeof v === 'bigint' ? { integer: String(v) } : v)))
      .sort();
    count += rows.length;
    hash.update(JSON.stringify([table, rows]));
  }
  return { count, digest: hash.digest('hex') };
}

export function requireMemory(db: DatabaseSync) {
  const databases = db.prepare('PRAGMA database_list').all();
  // integrity_check can attach SQLite's empty temp catalog.
  if (
    databases[0]?.name !== 'main' ||
    databases.some((d) => d.file !== '' || (d.name !== 'main' && d.name !== 'temp')) ||
    db.prepare('SELECT 1 FROM temp.sqlite_schema LIMIT 1').get()
  )
    throw new Error('DRILL_MEMORY_REQUIRED');
  if (db.isTransaction) throw new Error('DRILL_ALREADY_RUNNING');
}
// Only the sealed local copy, never a remote binding. Roll the test back even on success.
export async function rehearsePresence(db: DatabaseSync) {
  requireMemory(db);
  const tables = checkSchema(db, '0047');
  const before = fingerprint(db, tables);
  const documents = db.prepare('SELECT count(*) AS n FROM document_versions').get()!.n;
  const backups = db.prepare('SELECT count(*) AS n FROM document_backup_copies').get()!.n;
  db.exec('BEGIN');
  try {
    db.exec(readFileSync('db/migrations/' + file, 'utf8'));
    db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(file);
    checkSchema(db, '0048');
    if (db.prepare('SELECT 1 FROM customer_presence LIMIT 1').get())
      throw new Error('DRILL_PRESENCE_NOT_EMPTY');
    if (
      db.prepare('PRAGMA foreign_key_check').all().length ||
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
    )
      throw new Error('DRILL_INTEGRITY_FAILED');
    await verifyOperationalRecovery((sql) => db.prepare(sql).all());
    if (fingerprint(db, tables).digest !== before.digest) throw new Error('DRILL_DATA_CHANGED');
  } finally {
    db.exec('ROLLBACK');
  }
  checkSchema(db, '0047');
  if (fingerprint(db, tables).digest !== before.digest)
    throw new Error('DRILL_ROLLBACK_CHANGED_DATA');
  return {
    from: '0047',
    to: '0048',
    priorTables: tables.length,
    priorRows: before.count,
    rowsExact: true,
    schemaExact: true,
    rolledBack: true,
    documents,
    backups,
  };
}
