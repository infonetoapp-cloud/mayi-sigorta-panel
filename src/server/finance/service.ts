import { literalTurkishSearch } from '../db/literal-search';
import { z } from 'zod';
import type { AuthenticatedUserContext } from '../auth/identity';
import { evaluateAuthorization } from '../auth/authorization';
import { computePayloadHash } from '../mutations/canonical';
import { buildSafeAuditRecord } from '../mutations/audit';
import { parsePremiumMinor, type PolicyCreateInput } from '../policies/validation';
import {
  financeCommandSchema,
  activitySchema,
  type FinanceActivity,
  type FinancePending,
  financeQuerySchema,
  type FinanceReceivable,
  type FinanceDetail,
  type FinancePage,
  type FinanceMatches,
  type FinanceEntry,
  type FinanceRevision,
  type FinanceResult,
} from '../../shared/finance';
export class FinanceError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 500,
    readonly code: string,
    readonly duplicate?: { id: string; actorName: string; createdAt: string },
  ) {
    super(code);
  }
}
const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const resultSchema = z
  .object({ receivableId: key, version: z.number().int().positive(), entryId: key.nullable() })
  .strict();
const detailQuery = z
  .object({
    entriesBefore: key.optional(),
    revisionsBefore: z.coerce.number().int().positive().optional(),
    verifyEntry: key.optional(),
    verifyVersion: z.coerce.number().int().positive().optional(),
  })
  .strict();
const policyJoins = `JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id JOIN agency_memberships m ON m.agency_id=p.agency_id JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id`;
const joins = `JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.policy_id ${policyJoins}`;
const collected = `coalesce((SELECT sum(CASE WHEN e.kind='PAYMENT' THEN e.amount_minor ELSE -e.amount_minor END) FROM finance_entries e WHERE e.agency_id=r.agency_id AND e.receivable_id=r.id),0)`;
const sameReceivable = "r.agency_id=? AND r.policy_id=? AND r.status='ACTIVE'";
const dueSort = "CASE WHEN r.due_known=1 THEN r.due_date ELSE '9999-12-31' END";
const eligible =
  "(p.status='ACTIVE' OR (p.status IN ('CANCELLED','VOIDED') AND r.settled_version=p.version)) AND p.archived_at IS NULL AND c.archived_at IS NULL AND p.currency=r.currency";
const face = 'coalesce(r.agreed_minor,r.amount_minor)';
const review = `CASE WHEN r.status='VOIDED' THEN NULL
WHEN p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL OR p.currency<>r.currency THEN 'BLOCKED'
WHEN p.status<>'ACTIVE' AND r.settled_version IS NOT p.version THEN 'INACTIVE'
WHEN r.policy_premium_minor<>p.gross_premium_minor OR (r.policy_premium_minor IS NULL AND ${face}>${collected}) THEN 'PREMIUM'
WHEN r.agreed_minor IS NOT NULL AND r.agreed_minor<${collected} THEN 'CREDIT' END`;
const currentPremium = 'r.policy_premium_minor=p.gross_premium_minor';
const columns = `r.id,p.start_date startDate,p.end_date endDate,p.version policyVersion,p.gross_premium_minor premiumMinor,
${review} review,
(SELECT json_extract(v.details_json,'$.plate') FROM policy_vehicle_snapshots v WHERE v.agency_id=p.agency_id AND v.policy_id=p.id) plate,r.policy_id AS policyId,r.customer_id AS customerId,c.display_name AS customerName,p.policy_number AS policyNumber,b.name AS branchName,${face} AS amountMinor,${collected} AS collectedMinor,r.currency,CASE WHEN r.due_known=1 THEN r.due_date ELSE '' END AS dueDate,r.method,r.status,r.version,r.created_at AS createdAt`;
function active(ctx: AuthenticatedUserContext) {
  const m = ctx.memberships[0];
  if (!m || m.status !== 'ACTIVE') throw new FinanceError(403, 'FORBIDDEN');
  return m;
}
function gate(ctx: AuthenticatedUserContext, write = false, correct = false) {
  const m = active(ctx);
  const scope = (code: string, col: string) =>
    `EXISTS(SELECT 1 FROM membership_permissions g WHERE g.membership_id=m.id AND g.permission_code='${code}' AND (g.scope='AGENCY' OR (g.scope='ASSIGNED' AND (${col}=m.id${code === 'policy.read' ? ' OR c.assignee_membership_id=m.id' : ''}))))`;
  const customerScope = `m.id=? AND m.agency_id=? AND m.user_id=? AND m.permission_version=? AND m.status='ACTIVE' AND u.status='ACTIVE' AND a.status='ACTIVE' AND EXISTS(SELECT 1 FROM auth_identities ai WHERE ai.id=? AND ai.user_id=u.id AND ai.status='ACTIVE') AND (m.type='OWNER' OR (EXISTS(SELECT 1 FROM membership_permissions f WHERE f.membership_id=m.id AND f.finance_approved=1 AND f.permission_code='finance.read' AND f.scope='UNSCOPED') ${write ? "AND EXISTS(SELECT 1 FROM membership_permissions f WHERE f.membership_id=m.id AND f.finance_approved=1 AND f.permission_code='finance.manage' AND f.scope='UNSCOPED')" : ''} ${correct ? "AND EXISTS(SELECT 1 FROM membership_permissions f WHERE f.membership_id=m.id AND f.finance_approved=1 AND f.permission_code='finance.correct' AND f.scope='UNSCOPED')" : ''} AND ${scope('customer.read', 'c.assignee_membership_id')}`;
  return {
    customerSql: `${customerScope}))`,
    sql: `${customerScope} AND ${scope('policy.read', 'p.assignee_membership_id')})) AND (b.data_classification<>'HEALTH' OR EXISTS(SELECT 1 FROM membership_permissions h WHERE h.membership_id=m.id AND h.permission_code='sensitive.health.read' AND h.scope='UNSCOPED'))`,
    params: [m.id, m.agencyId, ctx.userId, m.permissionVersion, ctx.identityId],
  };
}
async function permission(db: D1Database, ctx: AuthenticatedUserContext, write = false) {
  const m = active(ctx);
  const r = await evaluateAuthorization(db, {
    context: ctx,
    action: write ? 'finance.manage' : 'finance.read',
    resource: { agencyId: m.agencyId, isCollection: true },
  });
  if (r.decision !== 'ALLOW') throw new FinanceError(403, 'FORBIDDEN');
}
async function canManage(db: D1Database, ctx: AuthenticatedUserContext, correct = false) {
  return (
    (
      await evaluateAuthorization(db, {
        context: ctx,
        action: correct ? 'finance.correct' : 'finance.manage',
        resource: { agencyId: active(ctx).agencyId, isCollection: true },
      })
    ).decision === 'ALLOW'
  );
}
export const financeToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
function monetary(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new FinanceError(500, 'BALANCE_INVALID');
  return n;
}
function dto(row: FinanceReceivable, today: string): FinanceReceivable {
  const balance = monetary(row.amountMinor) - monetary(row.collectedMinor);
  const remainingMinor = row.status === 'VOIDED' ? 0 : Math.max(0, balance);
  return {
    ...row,
    creditMinor: Math.max(0, -balance),
    remainingMinor,
    state:
      row.status === 'VOIDED'
        ? 'VOIDED'
        : remainingMinor === 0
          ? 'COLLECTED'
          : !row.review && row.dueDate && row.dueDate < today
            ? 'OVERDUE'
            : row.collectedMinor > 0
              ? 'PARTIAL'
              : 'OPEN',
  };
}
async function find(db: D1Database, ctx: AuthenticatedUserContext, id: string, write = false) {
  const g = gate(ctx, write);
  const r = await db
    .prepare(`SELECT ${columns} FROM finance_receivables r ${joins} WHERE r.id=? AND ${g.sql}`)
    .bind(id, ...g.params)
    .first<FinanceReceivable>();
  if (!r) throw new FinanceError(404, 'NOT_FOUND');
  return dto(r, financeToday());
}
const partyColumns = `p.id policyId,p.policy_number policyNumber,c.id customerId,c.display_name customerName,b.name branchName,(SELECT json_extract(v.details_json,'$.plate') FROM policy_vehicle_snapshots v WHERE v.agency_id=p.agency_id AND v.policy_id=p.id) plate`;
const pendingSource = (scope: string) =>
  `FROM (SELECT agency_id,id policy_id FROM policies) r ${joins} JOIN payment_methods pm ON pm.agency_id=p.agency_id AND pm.id=p.payment_method_id WHERE ${scope} AND p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL AND pm.code IN ('CRM_OPEN_TERM','OPEN_TERM') AND NOT EXISTS(SELECT 1 FROM finance_receivables existing WHERE existing.agency_id=p.agency_id AND existing.policy_id=p.id)`;
export async function financePending(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
): Promise<FinancePending> {
  await permission(db, ctx, true);
  const { offset } = z
      .strictObject({ offset: z.coerce.number().int().min(0).max(1000000).default(0) })
      .parse(raw),
    g = gate(ctx, true);
  const rows = await db
    .prepare(
      `SELECT ${partyColumns},p.gross_premium_minor premiumMinor,p.currency,p.start_date startDate ${pendingSource(g.sql)} ORDER BY p.created_at DESC,p.id LIMIT 26 OFFSET ?`,
    )
    .bind(...g.params, offset)
    .all<FinancePending['items'][number]>();
  return { items: rows.results.slice(0, 25), more: rows.results.length > 25 };
}
export async function financeActivity(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
): Promise<FinanceActivity> {
  await permission(db, ctx);
  const { from, to, offset } = activitySchema.parse(raw),
    g = gate(ctx);
  const base = `FROM finance_entries e JOIN finance_receivables r ON r.agency_id=e.agency_id AND r.id=e.receivable_id ${joins} WHERE ${g.sql} AND e.received_date BETWEEN ? AND ?`;
  const params = [...g.params, from, to];
  const [rows, sums] = await db.batch([
    db
      .prepare(
        `SELECT ${partyColumns},r.id receivableId,r.currency,e.id,e.kind,e.method,e.amount_minor amountMinor,e.received_date receivedDate,e.created_at createdAt,e.reason_code reasonCode,e.reverses_id reversesId,(SELECT employee.display_name FROM agency_memberships actor JOIN users employee ON employee.id=actor.user_id WHERE actor.id=e.actor_membership_id AND actor.agency_id=e.agency_id) actorName,(SELECT original.received_date FROM finance_entries original WHERE original.agency_id=e.agency_id AND original.id=e.reverses_id) originalDate ${base} ORDER BY e.received_date DESC,e.created_at DESC,e.id DESC LIMIT 26 OFFSET ?`,
      )
      .bind(...params, offset),
    db
      .prepare(
        `SELECT r.currency,e.method,sum(CASE WHEN e.kind='PAYMENT' THEN e.amount_minor ELSE 0 END) paid,sum(CASE WHEN e.kind='REVERSAL' THEN e.amount_minor ELSE 0 END) reversed ${base} GROUP BY r.currency,e.method ORDER BY r.currency,e.method`,
      )
      .bind(...params),
  ]);
  const totals = sums!.results as unknown as FinanceActivity['totals'];
  for (const s of totals) {
    monetary(s.paid);
    monetary(s.reversed);
  }
  return {
    items: rows!.results.slice(0, 25) as unknown as FinanceActivity['items'],
    more: rows!.results.length > 25,
    totals,
  };
}
function financeSearch(text: string, customerOnly = false) {
  const plate =
    "(SELECT json_extract(v.details_json,'$.plate') FROM policy_vehicle_snapshots v WHERE v.agency_id=p.agency_id AND v.policy_id=p.id)";
  const value = customerOnly
    ? 'c.display_name'
    : `c.display_name||char(31)||p.policy_number||char(31)||coalesce(${plate},'')`;
  return literalTurkishSearch(`replace(${value},' ','')`, text.replace(/\s+/g, ''));
}

// The open debt list stays authoritative for balances. Additional matches are
// discovery only and the chosen policy and balance are re-read before entry.
type MatchRow = FinanceMatches['policies'][number] & { priority: number; sortId: string };
function paymentCandidates(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  q: z.infer<typeof financeQuerySchema>,
  after?: { extra: number; id: string },
) {
  const g = gate(ctx, true);
  const where = [g.sql, "p.status='ACTIVE'", 'p.archived_at IS NULL', 'c.archived_at IS NULL'];
  const values: unknown[] = [...g.params];
  for (const [column, id] of [
    ['c.id', q.customerId],
    ['p.id', q.policyId],
    ['p.branch_id', q.branchId],
  ] as const) {
    if (id) {
      where.push(column + '=?');
      values.push(id);
    }
  }
  if (q.q) {
    const match = financeSearch(q.q);
    where.push(match.predicate);
    values.push(match.needle);
  }
  // The ordinary screen includes only policies awaiting an explicit open-term
  // confirmation. A deliberate lookup also finds other policies and paid debts.
  const searching = !!(q.q || q.customerId || q.policyId);
  if (q.desk && !searching)
    where.push(`EXISTS(SELECT 1 FROM payment_methods pm WHERE pm.agency_id=p.agency_id AND pm.id=p.payment_method_id AND pm.code IN ('CRM_OPEN_TERM','OPEN_TERM'))
    AND NOT EXISTS(SELECT 1 FROM finance_receivables older WHERE older.agency_id=p.agency_id AND older.policy_id=p.id)`);
  const state = `CASE WHEN r.id IS NULL THEN 'NEW' WHEN (${review}) IS NOT NULL THEN 'REVIEW'
    WHEN ${face}=${collected} THEN 'PAID' END`;
  const candidates = [
    `SELECT ${partyColumns},p.gross_premium_minor premiumMinor,p.currency,p.start_date startDate,p.end_date endDate,
    r.id receivableId,${state} state,CASE WHEN r.id IS NULL THEN 0 ELSE 1 END priority,p.id sortId
    FROM policies p ${policyJoins} LEFT JOIN finance_receivables r
    ON r.agency_id=p.agency_id AND r.policy_id=p.id AND r.status='ACTIVE'
    WHERE ${where.join(' AND ')} AND ${q.desk ? (searching ? '(r.id IS NULL OR (' + state + ")='PAID')" : 'r.id IS NULL') : q.view === 'ALL' ? 'r.id IS NULL' : '(' + state + ') IS NOT NULL'}`,
  ];
  if (q.q && !q.customerId && !q.policyId && !q.branchId) {
    // A namesake with no accessible policy must not disappear just because
    // another customer has a debt. Apply the same visibility gate inside NOT EXISTS.
    const match = financeSearch(q.q, true);
    candidates.push(`SELECT NULL,NULL,c.id,c.display_name,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,2,c.id
      FROM customers c JOIN agency_memberships m ON m.agency_id=c.agency_id
      JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id
      WHERE ${g.customerSql} AND c.archived_at IS NULL AND ${match.predicate}
      AND NOT EXISTS(SELECT 1 FROM policies p JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id
         WHERE p.agency_id=c.agency_id AND p.customer_id=c.id AND ${g.sql}
         AND ((p.status='ACTIVE' AND p.archived_at IS NULL) OR EXISTS(SELECT 1 FROM finance_receivables debt WHERE debt.agency_id=p.agency_id AND debt.policy_id=p.id AND debt.status='ACTIVE')))`);
    values.push(...g.params, match.needle, ...g.params);
  }
  if (after) values.push(after.extra, after.id);
  return db
    .prepare(
      `SELECT * FROM (${candidates.join(' UNION ALL ')})
    ${after ? 'WHERE (priority,sortId)>(?,?)' : ''} ORDER BY priority,sortId LIMIT ?`,
    )
    .bind(...values, (q.desk ? q.limit : 20) + 1);
}
function paymentMatches(rows: MatchRow[], limit: number): FinanceMatches {
  const matches: FinanceMatches = {
    policies: [],
    customers: [],
    more: rows.length > limit,
  };
  for (const { priority, sortId, ...row } of rows.slice(0, limit)) {
    if (priority === 2)
      matches.customers.push({ customerId: sortId, customerName: row.customerName });
    else matches.policies.push(row);
  }
  return matches;
}
export async function listFinance(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
  lookup = false,
): Promise<FinancePage> {
  await permission(db, ctx);
  const q = financeQuerySchema.parse(raw),
    today = financeToday(),
    g = gate(ctx);
  const where = [g.sql],
    params: unknown[] = [...g.params];
  const desk = q.desk && q.view === 'OPEN' && q.due === 'ALL';
  const balanceFilters = (amount: string, principal: string) => [
    ...(q.view === 'OPEN' || q.due !== 'ALL' ? [`${principal}>${amount}`] : []),
    ...(q.view === 'COLLECTED' ? [`${principal}=${amount}`] : []),
  ];
  if (desk) where.push("r.status='ACTIVE'");
  else if (q.view !== 'ALL' || q.due !== 'ALL')
    where.push("r.status='ACTIVE'", `(${review}) IS ${q.view === 'REVIEW' ? 'NOT ' : ''}NULL`);
  if (q.customerId) {
    where.push('c.id=?');
    params.push(q.customerId);
  }
  if (q.due === 'UNDATED') {
    where.push('r.due_known=0');
  } else if (q.due !== 'ALL') {
    where.push('r.due_known=1');
    where.push(q.due === 'OVERDUE' ? 'r.due_date<?' : 'r.due_date=?');
    params.push(today);
  }
  if (q.policyId) {
    where.push('p.id=?');
    params.push(q.policyId);
  }
  if (q.branchId) {
    where.push('p.branch_id=?');
    params.push(q.branchId);
  }
  if (q.q) {
    const { predicate, needle } = financeSearch(q.q);
    where.push(predicate);
    params.push(needle);
  }
  const binding = await computePayloadHash({
    actor: ctx.userId,
    identity: ctx.identityId,
    membership: active(ctx).id,
    agency: active(ctx).agencyId,
    pver: active(ctx).permissionVersion,
    filters: { ...q, cursor: null },
  });
  const totalWhere = where.join(' AND '),
    totalParams = [...params];
  if (desk) where.push(`(${face}>${collected} OR (${review}) IS NOT NULL)`);
  else where.push(...balanceFilters(collected, face));
  let after: { extra: number; id: string } | undefined;
  if (q.cursor) {
    try {
      const c = z
        .object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          id: key,
          extra: z.number().int().min(0).max(2).optional(),
          binding: z.string(),
          expires: z.number(),
        })
        .strict()
        .parse(JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')));
      if (c.binding !== binding || c.expires < Date.now()) throw Error();
      if (c.extra !== undefined) {
        if (!desk) throw Error();
        after = { extra: c.extra, id: c.id };
        where.push('0');
      } else {
        where.push(`(${dueSort},r.id)>(?,?)`);
        params.push(c.date, c.id);
      }
    } catch {
      throw new FinanceError(400, 'CURSOR_INVALID');
    }
  }
  const totalsBalanceFilters = balanceFilters('r.paid_minor', 'r.amount_minor');
  if (desk) totalsBalanceFilters.push("r.status='ACTIVE'");
  const pendingGate = gate(ctx, true);
  const manage = await canManage(db, ctx);
  const includeMatches =
    manage &&
    (desk ||
      (lookup &&
        (q.q || q.customerId) &&
        !q.cursor &&
        q.due === 'ALL' &&
        (q.view === 'OPEN' || q.view === 'ALL')));
  // Capture balances, totals and eligible first payments in the same snapshot:
  // a concurrent confirmation cannot make a policy disappear between reads.
  const [page, totals, pending, extra] = await db.batch([
    db
      .prepare(
        `SELECT ${columns} FROM finance_receivables r ${joins} WHERE ${where.join(' AND ')} ORDER BY ${dueSort},r.id LIMIT ?`,
      )
      .bind(...params, q.limit + 1),
    db
      .prepare(
        `WITH balances AS MATERIALIZED (
          SELECT r.currency,${face} amount_minor,CASE WHEN (${review}) IS NULL THEN r.status ELSE 'REVIEW' END status,r.due_known,r.due_date,
            CASE WHEN r.status='ACTIVE' THEN ${collected} ELSE 0 END AS paid_minor
          FROM finance_receivables r ${joins} WHERE ${totalWhere}
        )
        SELECT r.currency,
          sum(CASE WHEN r.status='ACTIVE' THEN r.amount_minor ELSE 0 END) AS amountMinor,
          sum(CASE WHEN r.status='ACTIVE' THEN r.paid_minor ELSE 0 END) AS collectedMinor,
sum(CASE WHEN r.status='ACTIVE' AND r.due_known=1 AND r.due_date=? THEN r.amount_minor-r.paid_minor ELSE 0 END) AS todayMinor,
sum(CASE WHEN r.status='ACTIVE' AND r.due_known=0 THEN r.amount_minor-r.paid_minor ELSE 0 END) AS undatedMinor,
sum(CASE WHEN r.status='ACTIVE' AND r.due_known=1 AND r.due_date<? THEN r.amount_minor-r.paid_minor ELSE 0 END) AS overdueMinor,
          sum(CASE WHEN r.status='ACTIVE' THEN r.amount_minor-r.paid_minor ELSE 0 END) AS remainingMinor
        FROM balances r
        ${totalsBalanceFilters.length ? `WHERE ${totalsBalanceFilters.join(' AND ')}` : ''}
        GROUP BY r.currency`,
      )
      .bind(...totalParams, today, today),
    db
      .prepare(
        `SELECT 1 ${pendingSource(pendingGate.sql)} ${q.policyId ? 'AND p.id=?' : ''} ${q.customerId ? 'AND c.id=?' : ''} LIMIT 1`,
      )
      .bind(
        ...pendingGate.params,
        ...(q.policyId ? [q.policyId] : []),
        ...(q.customerId ? [q.customerId] : []),
      ),
    ...(includeMatches ? [paymentCandidates(db, ctx, q, after)] : []),
  ]);
  const rows = page!.results as unknown as FinanceReceivable[],
    items = rows.slice(0, q.limit).map((r) => dto(r, today)),
    last = items.at(-1);
  const sums = totals!.results as unknown as FinancePage['totals'];
  for (const s of sums) {
    monetary(s.amountMinor);
    monetary(s.collectedMinor);
    monetary(s.remainingMinor);
    monetary(s.overdueMinor ?? 0);
  }
  const matches =
    includeMatches && (!desk || rows.length <= q.limit)
      ? paymentMatches(extra!.results as unknown as MatchRow[], desk ? q.limit - items.length : 20)
      : undefined;
  const endCustomer = matches?.customers.at(-1),
    endPolicy = matches?.policies.at(-1);
  const extraEnd = endCustomer
    ? { extra: 2, id: endCustomer.customerId }
    : endPolicy
      ? { extra: endPolicy.state === 'NEW' ? 0 : 1, id: endPolicy.policyId }
      : undefined;
  const more = rows.length > q.limit || (desk && matches?.more);
  return {
    ...(matches ? { matches } : {}),
    items,
    nextCursor:
      more && (last || extraEnd)
        ? Buffer.from(
            JSON.stringify({
              date: last?.dueDate || '9999-12-31',
              ...(desk && extraEnd ? extraEnd : { id: last!.id }),
              binding,
              expires: Date.now() + 900000,
            }),
          ).toString('base64url')
        : null,
    totals: sums,
    hasPending: !!pending?.results.length,
    canManage: manage,
    canCorrect: await canManage(db, ctx, true),
    today,
  };
}
export async function financeDetail(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  id: string,
  raw: unknown = {},
): Promise<FinanceDetail> {
  key.parse(id);
  await permission(db, ctx);
  const q = detailQuery.parse(raw),
    g = gate(ctx),
    today = financeToday();
  let before: { created_at: string; id: string } | null = null;
  if (q.entriesBefore) {
    before = await db
      .prepare(
        `SELECT e.created_at,e.id FROM finance_entries e JOIN finance_receivables r ON r.agency_id=e.agency_id AND r.id=e.receivable_id ${joins} WHERE r.id=? AND e.id=? AND ${g.sql}`,
      )
      .bind(id, q.entriesBefore, ...g.params)
      .first();
    if (!before) throw new FinanceError(400, 'CURSOR_INVALID');
  }
  const entryCols = `e.id,(SELECT employee.display_name FROM agency_memberships actor JOIN users employee ON employee.id=actor.user_id WHERE actor.id=e.actor_membership_id AND actor.agency_id=e.agency_id) actorName,e.kind,e.amount_minor AS amountMinor,e.received_date AS receivedDate,e.method,e.reverses_id AS reversesId,e.reason_code AS reasonCode,e.created_at AS createdAt,EXISTS(SELECT 1 FROM finance_entries x WHERE x.agency_id=e.agency_id AND x.reverses_id=e.id) AS reversed`;
  const entryBase = `FROM finance_entries e JOIN finance_receivables r ON r.agency_id=e.agency_id AND r.id=e.receivable_id ${joins} WHERE r.id=? AND ${g.sql}`;
  const revCols = `v.version,(SELECT employee.display_name FROM agency_memberships actor JOIN users employee ON employee.id=actor.user_id WHERE actor.id=v.actor_membership_id AND actor.agency_id=v.agency_id) actorName,coalesce(v.agreed_minor,v.amount_minor) AS amountMinor,CASE WHEN v.due_known=1 THEN v.due_date ELSE '' END AS dueDate,v.status,v.reason_code AS reasonCode,v.created_at AS createdAt`;
  const revBase = `FROM finance_revisions v JOIN finance_receivables r ON r.agency_id=v.agency_id AND r.id=v.receivable_id ${joins} WHERE r.id=? AND ${g.sql}`;
  const [parent, ep, rp, ev, rv] = await db.batch([
    db
      .prepare(`SELECT ${columns} FROM finance_receivables r ${joins} WHERE r.id=? AND ${g.sql}`)
      .bind(id, ...g.params),
    db
      .prepare(
        `SELECT ${entryCols} ${entryBase}${before ? ' AND (e.created_at<? OR (e.created_at=? AND e.id<?))' : ''} ORDER BY e.created_at DESC,e.id DESC LIMIT 51`,
      )
      .bind(id, ...g.params, ...(before ? [before.created_at, before.created_at, before.id] : [])),
    db
      .prepare(
        `SELECT ${revCols} ${revBase}${q.revisionsBefore ? ' AND v.version<?' : ''} ORDER BY v.version DESC LIMIT 51`,
      )
      .bind(id, ...g.params, ...(q.revisionsBefore ? [q.revisionsBefore] : [])),
    db
      .prepare(`SELECT ${entryCols} ${entryBase} AND e.id=?`)
      .bind(id, ...g.params, q.verifyEntry ?? ''),
    db
      .prepare(`SELECT ${revCols} ${revBase} AND v.version=?`)
      .bind(id, ...g.params, q.verifyVersion ?? 0),
  ]);
  const row = parent!.results[0] as unknown as FinanceReceivable | undefined;
  if (!row) throw new FinanceError(404, 'NOT_FOUND');
  const entries = ep!.results as unknown as FinanceEntry[],
    revisions = rp!.results as unknown as FinanceRevision[];
  return {
    receivable: dto(row, today),
    entries: entries.slice(0, 50).map((e) => ({ ...e, reversed: !!e.reversed })),
    revisions: revisions.slice(0, 50),
    entriesNextCursor: entries.length > 50 ? entries[49]!.id : null,
    revisionsNextCursor: revisions.length > 50 ? revisions[49]!.version : null,
    verifiedEntry: ev!.results[0]
      ? {
          ...(ev!.results[0] as unknown as FinanceEntry),
          reversed: !!(ev!.results[0] as unknown as FinanceEntry).reversed,
        }
      : null,
    verifiedRevision: (rv!.results[0] ?? null) as unknown as FinanceRevision | null,
    canManage: await canManage(db, ctx),
    canCorrect: await canManage(db, ctx, true),
    today,
  };
}
function changed(db: D1Database) {
  return db
    .prepare(
      "INSERT INTO d1_cas_assertions(id,expected,actual,failure_code) SELECT ?,1,changes(),'FINANCE_VERSION_CONFLICT'",
    )
    .bind(crypto.randomUUID());
}
interface Receipt {
  action: string;
  payload_fingerprint: string;
  response_body: string;
  status: string;
  response_status: number;
}
type NewPolicyBatch = {
  parent: { id: string; customer_id: string; gross_premium_minor: number };
  statements: D1PreparedStatement[];
};

// Prepared only for a server-generated policy ID. The caller commits these in the
// policy batch. The parent receipt covers the complete request, including finance.
export async function preparePolicyFinance(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  policyId: string,
  policy: PolicyCreateInput,
) {
  if (!policy.finance) return [];
  await permission(db, ctx);
  const minor = BigInt(policy.grossPremiumMinor);
  const bundle: NewPolicyBatch = {
    parent: {
      id: policyId,
      customer_id: policy.customerId,
      gross_premium_minor: policy.grossPremiumMinor,
    },
    statements: [],
  };
  const { data } = await runFinance(
    db,
    ctx,
    {
      kind: 'CREATE',
      policyId,
      customerId: policy.customerId,
      expectedPolicyVersion: 1,
      amount: String(minor / 100n) + '.' + String(minor % 100n).padStart(2, '0'),
      method: 'DEFERRED',
      ...policy.finance,
    },
    crypto.randomUUID(),
    bundle,
  );
  // Check the exact first revision and payment before the enclosing batch can commit.
  const { initial, dueDate } = policy.finance;
  bundle.statements.push(
    db
      .prepare(
        `
    INSERT INTO d1_cas_assertions(id,expected,actual,failure_code)
    SELECT ?,1,EXISTS(
      SELECT 1 FROM finance_receivables r
      JOIN finance_revisions v ON v.agency_id=r.agency_id AND v.receivable_id=r.id AND v.version=1
      WHERE r.id=? AND r.agency_id=? AND r.policy_id=? AND r.customer_id=?
        AND r.amount_minor=? AND r.currency=? AND r.version=1 AND r.status='ACTIVE'
        AND v.amount_minor=r.amount_minor AND r.due_known=? AND (?='' OR r.due_date=?)
        AND (SELECT count(*) FROM finance_entries WHERE receivable_id=r.id AND agency_id=r.agency_id)=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM finance_entries e
          WHERE e.id=? AND e.agency_id=r.agency_id AND e.receivable_id=r.id AND e.kind='PAYMENT'
            AND e.amount_minor=? AND e.method=? AND e.received_date=? AND e.actor_membership_id=?))
    ),'FINANCE_VERSION_CONFLICT'`,
      )
      .bind(
        crypto.randomUUID(),
        data.receivableId,
        active(ctx).agencyId,
        policyId,
        policy.customerId,
        policy.grossPremiumMinor,
        policy.currency,
        +!!dueDate,
        dueDate,
        dueDate,
        +!!initial,
        data.entryId,
        data.entryId,
        initial ? parsePremiumMinor(initial.amount) : null,
        initial?.method ?? null,
        initial?.receivedDate ?? null,
        active(ctx).id,
      ),
  );
  return bundle.statements;
}

export function writeFinance(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
  idempotencyKey: string,
) {
  return runFinance(db, ctx, raw, idempotencyKey);
}
async function runFinance(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
  idempotencyKey: string,
  bundle?: NewPolicyBatch,
): Promise<{ data: FinanceResult; replayed: boolean }> {
  key.parse(idempotencyKey);
  const input = financeCommandSchema.parse(raw),
    m = active(ctx),
    action = 'finance.' + input.kind.toLowerCase();
  await permission(db, ctx, true);
  const fingerprint = await computePayloadHash({ action, payload: input });
  async function replay() {
    const receipt = await db
      .prepare(
        'SELECT action,payload_fingerprint,response_body,status,response_status FROM operation_receipts WHERE agency_id=? AND actor_user_id=? AND actor_membership_id=? AND idempotency_key=?',
      )
      .bind(m.agencyId, ctx.userId, m.id, idempotencyKey)
      .first<Receipt>();
    if (!receipt) return null;
    if (
      receipt.action !== action ||
      receipt.payload_fingerprint !== fingerprint ||
      receipt.status !== 'COMPLETED' ||
      receipt.response_status !== 200
    )
      throw new FinanceError(409, 'IDEMPOTENCY_CONFLICT');
    const stored = z
      .object({ result: resultSchema, command: financeCommandSchema })
      .strict()
      .parse(JSON.parse(receipt.response_body));
    if ((await computePayloadHash({ action, payload: stored.command })) !== fingerprint)
      throw new FinanceError(409, 'RECEIPT_INVALID');
    const result = stored.result;
    if (
      result.version !== (input.kind === 'CREATE' ? 1 : input.expectedVersion + 1) ||
      (input.kind !== 'CREATE' && result.receivableId !== input.receivableId) ||
      (['COLLECT', 'REVERSE'].includes(input.kind) ||
        (input.kind === 'CREATE' && !!input.initial)) !==
        (result.entryId !== null)
    )
      throw new FinanceError(409, 'RECEIPT_INVALID');
    const r = await find(db, ctx, result.receivableId, true);
    if (input.kind === 'CREATE' && r.policyId !== input.policyId)
      throw new FinanceError(409, 'RECEIPT_INVALID');
    const proof = await db
      .prepare(
        "SELECT count(*) n FROM audit_events WHERE agency_id=? AND actor_user_id=? AND actor_membership_id=? AND action=? AND target_id=? AND idempotency_key=? AND outcome='SUCCESS'",
      )
      .bind(m.agencyId, ctx.userId, m.id, action, result.receivableId, idempotencyKey)
      .first<{ n: number }>();
    if (proof?.n !== 1) throw new FinanceError(409, 'RECEIPT_INVALID');
    if (result.entryId) {
      const e = await db
        .prepare('SELECT id FROM finance_entries WHERE agency_id=? AND receivable_id=? AND id=?')
        .bind(m.agencyId, result.receivableId, result.entryId)
        .first();
      if (!e) throw new FinanceError(409, 'RECEIPT_INVALID');
    }
    return { data: result, replayed: true };
  }
  const old = bundle ? null : await replay();
  if (old) return old;
  let g = gate(ctx, true);
  const now = new Date().toISOString(),
    today = financeToday();
  let policyId: string,
    receivableId: string,
    premium: number,
    current: FinanceReceivable | null = null;
  if (input.kind === 'CREATE') {
    const parent =
      bundle?.parent ??
      (await db
        .prepare(
          `SELECT p.id,p.customer_id,p.gross_premium_minor FROM policies p JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id JOIN agency_memberships m ON m.agency_id=p.agency_id JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id WHERE p.id=? AND p.version=? AND p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL AND ${g.sql}`,
        )
        .bind(input.policyId, input.expectedPolicyVersion, ...g.params)
        .first<{ id: string; customer_id: string; gross_premium_minor: number }>());
    if (!parent || (input.customerId && input.customerId !== parent.customer_id))
      throw new FinanceError(404, 'NOT_FOUND');
    policyId = parent.id;
    premium = parent.gross_premium_minor;
    receivableId = crypto.randomUUID();
  } else {
    current = await find(db, ctx, input.receivableId, true);
    if (current.status !== 'ACTIVE' || current.version !== input.expectedVersion)
      throw new FinanceError(409, 'VERSION_CONFLICT');
    if (
      input.kind === 'COLLECT' &&
      ((input.policyId && input.policyId !== current.policyId) ||
        (input.customerId && input.customerId !== current.customerId))
    )
      throw new FinanceError(404, 'NOT_FOUND');
    if (
      (input.kind === 'COLLECT' && current.review) ||
      (input.kind === 'ADJUST' &&
        (current.review === 'BLOCKED' ||
          (current.review === 'INACTIVE' && !input.settle) ||
          ((current.review || input.settle) &&
            input.expectedPolicyVersion !== current.policyVersion)))
    )
      throw new FinanceError(409, 'FINANCE_REVIEW');
    policyId = current.policyId;
    premium = current.premiumMinor!;
    receivableId = current.id;
  }
  let amountMinor: number | null = null;
  if ('amount' in input) {
    try {
      amountMinor = parsePremiumMinor(input.amount);
    } catch {
      throw new FinanceError(400, 'AMOUNT_INVALID');
    }
    if (
      amountMinor <= 0 &&
      !(input.kind === 'ADJUST' && input.settle && current!.collectedMinor > 0)
    )
      throw new FinanceError(400, 'AMOUNT_INVALID');
  }
  if (
    input.kind === 'COLLECT' &&
    (input.receivedDate > today || amountMinor! > current!.remainingMinor)
  )
    throw new FinanceError(400, 'COLLECTION_INVALID');
  const correct =
    input.kind === 'VOID' ||
    input.kind === 'REVERSE' ||
    (input.kind === 'CREATE' && premium !== amountMinor) ||
    (input.kind === 'ADJUST' &&
      (!!input.settle ||
        !!current!.review ||
        current!.amountMinor !== amountMinor ||
        input.reasonCode !== 'DUE_DATE_CHANGED'));
  if (correct) {
    if (!(await canManage(db, ctx, true))) throw new FinanceError(403, 'FORBIDDEN');
    g = gate(ctx, true, true);
  }
  if (input.kind === 'ADJUST' && input.settle && !current!.review)
    throw new FinanceError(409, 'FINANCE_REVIEW');
  if (input.kind === 'ADJUST' && !input.settle && amountMinor! < current!.collectedMinor)
    throw new FinanceError(400, 'AMOUNT_BELOW_COLLECTIONS');
  if (input.kind === 'VOID' && current!.collectedMinor !== 0)
    throw new FinanceError(409, 'COLLECTIONS_EXIST');
  const payment = input.kind === 'CREATE' ? input.initial : input.kind === 'COLLECT' ? input : null;
  let paidMinor = 0;
  if (payment) {
    try {
      paidMinor = parsePremiumMinor(payment.amount);
    } catch {
      throw new FinanceError(400, 'AMOUNT_INVALID');
    }
    if (paidMinor <= 0 || paidMinor > amountMinor! || payment.receivedDate > today)
      throw new FinanceError(400, 'COLLECTION_INVALID');
  }
  if (input.kind === 'COLLECT') {
    if (input.nextDueDate && paidMinor === current!.remainingMinor)
      throw new FinanceError(400, 'COLLECTION_INVALID');
    const duplicate = await db
      .prepare(
        `SELECT e.id,e.created_at createdAt,employee.display_name actorName FROM finance_entries e JOIN agency_memberships actor ON actor.id=e.actor_membership_id AND actor.agency_id=e.agency_id JOIN users employee ON employee.id=actor.user_id JOIN finance_receivables r ON e.receivable_id=r.id AND e.agency_id=r.agency_id ${joins} WHERE ${g.sql} AND r.id=? AND e.kind='PAYMENT' AND e.amount_minor=? AND e.received_date=? AND e.method=? AND NOT EXISTS(SELECT 1 FROM finance_entries x WHERE x.agency_id=e.agency_id AND x.reverses_id=e.id) ORDER BY e.created_at DESC,e.id DESC LIMIT 1`,
      )
      .bind(...g.params, receivableId, paidMinor, input.receivedDate, input.method)
      .first<{ id: string; actorName: string; createdAt: string }>();
    if (duplicate && duplicate.id !== input.confirmEntryId)
      throw new FinanceError(409, 'POSSIBLE_DUPLICATE', duplicate);
  }
  const dueChange = input.kind === 'COLLECT' ? input.nextDueDate : undefined;
  const entryId = payment || input.kind === 'REVERSE' ? crypto.randomUUID() : null,
    result: FinanceResult = {
      receivableId,
      version: input.kind === 'CREATE' ? 1 : input.expectedVersion + 1,
      entryId,
    };
  const stmts: D1PreparedStatement[] = [];
  const similarParams = [m.agencyId, policyId];
  if (input.kind === 'CREATE')
    stmts.push(
      db
        .prepare(
          `INSERT INTO finance_receivables(id,agency_id,policy_id,customer_id,amount_minor,currency,due_date,due_known,policy_premium_minor,method,status,version,created_at,updated_at) SELECT ?,p.agency_id,p.id,p.customer_id,?,p.currency,?,?,p.gross_premium_minor,?,'ACTIVE',1,?,? FROM policies p WHERE p.agency_id=? AND p.id=? AND p.version=? AND p.status='ACTIVE' AND p.archived_at IS NULL AND EXISTS(SELECT 1 FROM finance_receivables r WHERE ${sameReceivable})=?`,
        )
        .bind(
          receivableId,
          amountMinor,
          input.dueDate || today,
          +!!input.dueDate,
          input.method,
          now,
          now,
          m.agencyId,
          policyId,
          input.expectedPolicyVersion,
          ...similarParams,
          0,
        ),
      changed(db),
    );
  else
    stmts.push(
      db
        .prepare(
          `UPDATE finance_receivables SET version=version+1,updated_at=?${input.kind === 'ADJUST' ? ',amount_minor=?,due_date=?,due_known=?,policy_premium_minor=?,agreed_minor=?,settled_version=?' : dueChange ? ',due_date=?,due_known=1' : ''}${input.kind === 'VOID' ? ",status='VOIDED'" : ''} WHERE agency_id=? AND id=? AND version=? AND status='ACTIVE'`,
        )
        .bind(
          now,
          ...(input.kind === 'ADJUST'
            ? [
                Math.max(amountMinor!, current!.collectedMinor),
                input.dueDate || today,
                +!!input.dueDate,
                current!.premiumMinor,
                amountMinor! < current!.collectedMinor ? amountMinor : null,
                current!.policyVersion,
              ]
            : dueChange
              ? [dueChange]
              : []),
          m.agencyId,
          receivableId,
          input.expectedVersion,
        ),
      changed(db),
    );
  if (payment?.referenceHash) {
    if (payment.method !== 'BANK') throw new FinanceError(400, 'VALIDATION_ERROR');
    stmts.push(
      db
        .prepare(
          `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code) SELECT ?,0,EXISTS(SELECT 1 FROM finance_entries e WHERE e.agency_id=? AND e.reference_hash=? AND NOT EXISTS(SELECT 1 FROM finance_entries x WHERE x.agency_id=e.agency_id AND x.reverses_id=e.id)),'FINANCE_REFERENCE'`,
        )
        .bind(crypto.randomUUID(), m.agencyId, payment.referenceHash),
    );
  }
  if (payment)
    stmts.push(
      db
        .prepare(
          "INSERT INTO finance_entries(id,agency_id,receivable_id,kind,amount_minor,received_date,method,actor_membership_id,created_at,reference_hash) VALUES(?,?,?,'PAYMENT',?,?,?,?,?,?)",
        )
        .bind(
          entryId,
          m.agencyId,
          receivableId,
          paidMinor,
          payment.receivedDate,
          payment.method,
          m.id,
          now,
          payment.referenceHash ?? null,
        ),
      changed(db),
    );
  if (input.kind === 'REVERSE')
    stmts.push(
      db
        .prepare(
          "INSERT INTO finance_entries(id,agency_id,receivable_id,kind,amount_minor,received_date,method,reverses_id,reason_code,actor_membership_id,created_at) SELECT ?,e.agency_id,e.receivable_id,'REVERSAL',e.amount_minor,?,e.method,e.id,?,?,? FROM finance_entries e WHERE e.agency_id=? AND e.receivable_id=? AND e.id=? AND e.kind='PAYMENT' AND NOT EXISTS(SELECT 1 FROM finance_entries x WHERE x.agency_id=e.agency_id AND x.reverses_id=e.id)",
        )
        .bind(entryId, today, input.reasonCode, m.id, now, m.agencyId, receivableId, input.entryId),
      changed(db),
    );
  if (input.kind === 'CREATE' || input.kind === 'ADJUST' || input.kind === 'VOID' || dueChange)
    stmts.push(
      db
        .prepare(
          'INSERT INTO finance_revisions(id,agency_id,receivable_id,version,amount_minor,due_date,due_known,policy_premium_minor,settled_version,agreed_minor,status,reason_code,actor_membership_id,created_at) SELECT ?,r.agency_id,r.id,r.version,r.amount_minor,r.due_date,r.due_known,r.policy_premium_minor,r.settled_version,r.agreed_minor,r.status,?,?,? FROM finance_receivables r WHERE r.agency_id=? AND r.id=? AND r.version=?',
        )
        .bind(
          crypto.randomUUID(),
          'reasonCode' in input ? input.reasonCode : dueChange ? 'DUE_DATE_CHANGED' : null,
          m.id,
          now,
          m.agencyId,
          receivableId,
          result.version,
        ),
      changed(db),
    );
  const authority = db
    .prepare(
      `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code) SELECT ?,1,CASE WHEN EXISTS(SELECT 1 FROM finance_receivables r ${joins} WHERE r.id=? AND r.policy_id=? AND ${g.sql}${['CREATE', 'COLLECT', 'ADJUST'].includes(input.kind) ? ` AND p.version=? AND ${eligible} AND ${currentPremium}` : ''}) THEN 1 ELSE 0 END,?`,
    )
    .bind(
      crypto.randomUUID(),
      receivableId,
      policyId,
      ...g.params,
      ...(input.kind === 'CREATE'
        ? [input.expectedPolicyVersion]
        : input.kind === 'COLLECT' || input.kind === 'ADJUST'
          ? [current!.policyVersion]
          : []),
      bundle ? 'MEMBERSHIP_PERMISSION_NOT_FOUND' : 'FINANCE_AUTHORITY_CHANGED',
    );
  const audit = buildSafeAuditRecord({
    id: crypto.randomUUID(),
    agencyId: m.agencyId,
    actorUserId: ctx.userId,
    actorMembershipId: m.id,
    action,
    targetType: 'finance_receivables',
    targetId: receivableId,
    correlationId: crypto.randomUUID(),
    idempotencyKey,
    outcome: 'SUCCESS',
    metadata: {
      targetVersion: result.version,
      changedFields: [input.kind],
      ...('reasonCode' in input ? { reasonCode: input.reasonCode } : {}),
    },
    createdAt: now,
  });
  const receipt = db
    .prepare(
      "INSERT INTO operation_receipts(id,agency_id,actor_user_id,actor_membership_id,action,idempotency_key,payload_fingerprint,status,response_status,response_body,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'COMPLETED',200,?,?,?)",
    )
    .bind(
      crypto.randomUUID(),
      m.agencyId,
      ctx.userId,
      m.id,
      action,
      idempotencyKey,
      fingerprint,
      JSON.stringify({ result, command: input }),
      now,
      now,
    );
  const statements = [
    receipt,
    ...stmts,
    authority,
    db
      .prepare(
        'INSERT INTO audit_events(id,agency_id,actor_user_id,actor_membership_id,action,target_type,target_id,correlation_id,idempotency_key,outcome,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        audit.id,
        audit.agencyId,
        audit.actorUserId,
        audit.actorMembershipId,
        audit.action,
        audit.targetType,
        audit.targetId,
        audit.correlationId,
        audit.idempotencyKey,
        audit.outcome,
        audit.metadataJson,
        audit.createdAt,
      ),
  ];
  if (bundle) {
    bundle.statements.push(...statements);
    return { data: result, replayed: false };
  }
  try {
    await db.batch(statements);
  } catch (error) {
    const r = await replay();
    if (r) return r;
    const message = error instanceof Error ? error.message : String(error);
    if (
      payment?.referenceHash &&
      (await db
        .prepare(
          'SELECT 1 FROM finance_entries e WHERE e.agency_id=? AND e.reference_hash=? AND NOT EXISTS(SELECT 1 FROM finance_entries x WHERE x.agency_id=e.agency_id AND x.reverses_id=e.id)',
        )
        .bind(m.agencyId, payment.referenceHash)
        .first())
    )
      throw new FinanceError(409, 'REFERENCE_USED');
    if (input.kind === 'CREATE' && message.includes('OPTIMISTIC_CONCURRENCY_CONFLICT')) {
      const duplicate = await db
        .prepare(
          `SELECT 1 FROM finance_receivables r ${joins} WHERE ${sameReceivable} AND p.version=? AND p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL AND ${g.sql} LIMIT 1`,
        )
        .bind(...similarParams, input.expectedPolicyVersion, ...g.params)
        .first();
      if (duplicate) throw new FinanceError(409, 'FINANCE_DUPLICATE_RECEIVABLE');
    }
    if (
      message.includes('FINANCE_') ||
      message.includes('OPTIMISTIC_CONCURRENCY_CONFLICT') ||
      message.includes('UNIQUE constraint')
    )
      throw new FinanceError(409, 'FINANCE_CONFLICT');
    throw error;
  }
  return { data: result, replayed: false };
}
