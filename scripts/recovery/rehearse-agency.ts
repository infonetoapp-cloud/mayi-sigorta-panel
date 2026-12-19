import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { checkSchema, requireMemory } from './rehearse-presence';
import { restoreMigrationFiles } from './local-restore-proof';
import { verifyOperationalRecovery } from './operational-data-proof';

const steps = ['0049', '0050', '0051', '0052', '0053', '0054'] as const;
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
// Predict the only three tables with intentionally changed rows in the staff rollout.
// Keep this check independent of the migration and never return account details.
function staffProof(db: DatabaseSync) {
  const read = (table: string) => {
    const q = db.prepare('SELECT * FROM ' + ident(table));
    q.setReadBigInts(true);
    return q.all();
  };
  const staff = read('agency_memberships'),
    permissions = read('membership_permissions'),
    sessions = read('local_sessions');
  const pairs = ['finance.read', 'finance.manage'];
  const activeUsers = new Set(
    db
      .prepare("SELECT id FROM users WHERE status='ACTIVE'")
      .all()
      .map((r) => r.id),
  );
  const single = count(db, 'agencies') === 1 && count(db, "agencies WHERE status='ACTIVE'") === 1;
  const expected = new Set<string>();
  const revoked = new Set<unknown>();
  for (const m of staff) {
    if (!single || m.type !== 'MEMBER' || m.status !== 'ACTIVE' || !activeUsers.has(m.user_id))
      continue;
    const grants = permissions.filter((g) => g.membership_id === m.id);
    if (
      !['customer.read', 'policy.read'].every((code) =>
        grants.some(
          (g) => g.permission_code === code && (g.scope === 'ASSIGNED' || g.scope === 'AGENCY'),
        ),
      )
    )
      continue;
    if (
      pairs.every((code) =>
        grants.some(
          (g) => g.permission_code === code && g.finance_approved === 1n && g.scope === 'UNSCOPED',
        ),
      )
    )
      continue;
    m.version = BigInt(String(m.version)) + 1n;
    m.permission_version = BigInt(String(m.permission_version)) + 1n;
    for (const code of pairs) {
      const g = grants.find((row) => row.permission_code === code);
      if (!g) expected.add(JSON.stringify([m.id, code]));
      else if (g.scope === 'UNSCOPED') g.finance_approved = 1n;
      else throw Error('DRILL_FINANCE_SCOPE');
    }
    for (const s of sessions)
      if (s.membership_id === m.id && s.revoked_at === null) revoked.add(s.token_hash);
  }
  return () => {
    const actual = read('membership_permissions'),
      old = new Set(permissions.map((g) => g.id));
    const added = expected.size;
    for (const g of actual)
      if (!old.has(g.id)) {
        if (
          !expected.delete(JSON.stringify([g.membership_id, g.permission_code])) ||
          g.finance_approved !== 1n ||
          g.scope !== 'UNSCOPED'
        )
          throw Error('DRILL_NEW_GRANT');
      }
    const after = read('local_sessions');
    for (const s of after)
      if (revoked.has(s.token_hash)) {
        if (typeof s.revoked_at !== 'bigint' || s.revoked_at <= 0n)
          throw Error('DRILL_SESSION_ACTIVE');
        s.revoked_at = null;
      }
    const equal = (a: typeof staff, b: typeof staff, key: string) => {
      const byId = new Map(a.map((row) => [row[key], row]));
      return (
        a.length === b.length &&
        b.every((row) => {
          const prior = byId.get(row[key]);
          return prior && Object.entries(row).every(([k, v]) => prior[k] === v);
        })
      );
    };
    if (
      expected.size ||
      !equal(staff, read('agency_memberships'), 'id') ||
      !equal(
        permissions,
        actual.filter((g) => old.has(g.id)),
        'id',
      ) ||
      !equal(sessions, after, 'token_hash')
    )
      throw Error('DRILL_STAFF_DIFFERENCE');
    return added;
  };
}
// Compare only pre-existing columns after expansion. Keep row multiplicity and integer precision.
export async function rehearseAgency(db: DatabaseSync) {
  requireMemory(db);
  const last = db.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1').get()?.name;
  const start =
    last === '0053_staff_collections.sql'
      ? '0053'
      : last === '0052_branch_coverage.sql'
        ? '0052'
        : last === '0051_finance_tracking.sql'
          ? '0051'
          : '0048';
  const tables = checkSchema(db, start);
  await validate(db);
  const before = snapshot(db, [...tables, 'd1_migrations']);
  const priorRows = before.reduce((n, t) => n + size(t.prior), 0);
  const results = [];
  let staffBaseline: ReturnType<typeof snapshot> | undefined;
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
      const verifyStaff = version === '0053' ? staffProof(db) : null;
      db.exec(readFileSync('db/migrations/' + file, 'utf8'));
      db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(file);
      checkSchema(db, version);
      await validate(db);
      if (staffBaseline) compare(db, staffBaseline, true);
      const added = compare(
        db,
        verifyStaff || staffBaseline
          ? before.filter(
              (t) =>
                !['agency_memberships', 'membership_permissions', 'local_sessions'].includes(
                  t.table,
                ),
            )
          : before,
        false,
      );
      const newGrants = verifyStaff?.();
      if (verifyStaff)
        staffBaseline = snapshot(db, [
          'agency_memberships',
          'membership_permissions',
          'local_sessions',
        ]);
      if (newGrants) added.membership_permissions = newGrants;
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
      results.push({ version, added, catalog: catalog(db, version >= '0052') });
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
