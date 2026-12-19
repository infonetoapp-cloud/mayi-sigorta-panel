import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { checkSchema, requireMemory } from './rehearse-presence';
import { restoreMigrationFiles } from './local-restore-proof';
import { verifyOperationalRecovery } from './operational-data-proof';

const steps = ['0049', '0050', '0051', '0052'] as const;
const extra = new Set(['insurers', 'insurance_products', 'd1_migrations']);
function ident(value: string) {
  if (!/^[a-z_][a-z0-9_]*$/iu.test(value)) throw Error('DRILL_IDENTIFIER_INVALID');
  return '"' + value + '"';
}
function hashes(db: DatabaseSync, sql: string) {
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  const rows = new Map<string, number>();
  for (const row of stmt.iterate()) {
    const key = createHash('sha256')
      .update(JSON.stringify(row, (_, v) => (typeof v === 'bigint' ? { integer: String(v) } : v)))
      .digest('hex');
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  return rows;
}
function size(rows: Map<string, number>) {
  let n = 0;
  for (const count of rows.values()) n += count;
  return n;
}
function snapshot(db: DatabaseSync, tables: string[]) {
  return tables.map((table) => {
    const cols = db
      .prepare('PRAGMA table_info(' + ident(table) + ')')
      .all()
      .map((r) => ident(String(r.name)));
    const sql = 'SELECT ' + cols.join(',') + ' FROM ' + ident(table);
    return { table, sql, prior: hashes(db, sql) };
  });
}
function compare(db: DatabaseSync, before: ReturnType<typeof snapshot>, rollback: boolean) {
  const added: Record<string, number> = {};
  for (const { table, sql, prior } of before) {
    const now = hashes(db, sql);
    for (const [k, n] of prior) if ((now.get(k) ?? 0) < n) throw Error('DRILL_PRIOR_ROW_CHANGED');
    const delta = size(now) - size(prior);
    if (delta && (rollback || !extra.has(table))) throw Error('DRILL_UNEXPECTED_ADDITION');
    if (delta) added[table] = delta;
  }
  return added;
}
function count(db: DatabaseSync, sql: string) {
  return Number(db.prepare('SELECT count(*) n FROM ' + sql).get()!.n);
}
async function validate(db: DatabaseSync) {
  if (
    db.prepare('PRAGMA foreign_key_check').all().length ||
    db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
  )
    throw Error('DRILL_INTEGRITY_FAILED');
  await verifyOperationalRecovery((sql) => db.prepare(sql).all());
}
function catalog(db: DatabaseSync, allBranches: boolean) {
  const pairs = `insurers i JOIN insurance_branches b ON b.agency_id=i.agency_id
 WHERE i.status='ACTIVE' AND b.status='ACTIVE'`;
  const product = `SELECT 1 FROM insurance_products p WHERE p.agency_id=i.agency_id AND p.insurer_id=i.id AND p.branch_id=b.id`;
  const scope = allBranches
    ? pairs
    : pairs +
      ` AND EXISTS(
 SELECT 1 FROM insurance_products p JOIN insurers a ON a.id=p.insurer_id AND a.agency_id=p.agency_id
 WHERE p.agency_id=i.agency_id AND a.code='ANADOLU' AND a.status='ACTIVE' AND p.status='ACTIVE' AND p.branch_id=b.id)`;
  const missing = count(db, scope + ` AND NOT EXISTS(${product})`);
  const inactiveOnly = count(
    db,
    scope + ` AND EXISTS(${product}) AND NOT EXISTS(${product} AND p.status='ACTIVE')`,
  );
  if (missing) throw Error('DRILL_BRANCH_COVERAGE_INCOMPLETE');
  return {
    insurers: count(db, "insurers WHERE status='ACTIVE'"),
    products: count(db, "insurance_products WHERE status='ACTIVE'"),
    missing,
    inactiveOnly,
  };
}
// Compare only pre-existing columns after expansion. Keep row multiplicity and integer precision.
export async function rehearseAgency(db: DatabaseSync) {
  requireMemory(db);
  const last = db.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1').get()?.name;
  const start = last === '0051_finance_tracking.sql' ? '0051' : '0048';
  const tables = checkSchema(db, start);
  await validate(db);
  const before = snapshot(db, [...tables, 'd1_migrations']);
  const priorRows = before.reduce((n, t) => n + size(t.prior), 0);
  const results = [];
  const balances = `SELECT r.id,r.customer_id,r.policy_id,r.status,r.currency,r.amount_minor,r.due_date,
 coalesce((SELECT sum(CASE WHEN e.kind='PAYMENT' THEN e.amount_minor ELSE -e.amount_minor END)
 FROM finance_entries e WHERE e.receivable_id=r.id AND e.agency_id=r.agency_id),0) AS paid
 FROM finance_receivables r`;
  const old = hashes(db, balances);
  db.exec('BEGIN');
  try {
    for (const version of steps) {
      if (version <= start) continue;
      const file = restoreMigrationFiles(version).at(-1);
      if (!file?.startsWith(version + '_')) throw Error('DRILL_REFERENCE_INVALID');
      db.exec(readFileSync('db/migrations/' + file, 'utf8'));
      db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(file);
      checkSchema(db, version);
      await validate(db);
      const added = compare(db, before, false);
      if (
        start === '0048' &&
        version !== '0049' &&
        count(
          db,
          'sales_cases WHERE tracking_key IS NOT NULL OR tracking_label IS NOT NULL OR tracking_insurer_id IS NOT NULL OR tracking_vehicle_id IS NOT NULL',
        )
      )
        throw Error('DRILL_TRACKING_CHANGED');
      if (version === '0051') {
        if (count(db, 'membership_permissions WHERE finance_approved<>0'))
          throw Error('DRILL_IMPLICIT_FINANCE_GRANT');
        for (const t of ['finance_receivables', 'finance_revisions'])
          if (
            count(
              db,
              t +
                ' WHERE due_known<>1 OR policy_premium_minor IS NOT NULL OR agreed_minor IS NOT NULL OR settled_version IS NOT NULL',
            )
          )
            throw Error('DRILL_HISTORICAL_FINANCE_CHANGED');
      }
      const now = hashes(db, balances);
      if (size(old) !== size(now) || [...old].some(([k, n]) => now.get(k) !== n))
        throw Error('DRILL_BALANCE_CHANGED');
      results.push({ version, added, catalog: catalog(db, version === '0052') });
    }
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
  checkSchema(db, start);
  compare(db, before, true);
  await validate(db);
  return {
    priorTables: before.length,
    priorRows,
    balances: size(old),
    rowsExact: true,
    rolledBack: true,
    results,
  };
}
