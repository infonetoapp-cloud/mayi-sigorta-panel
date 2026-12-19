import { z } from 'zod';
import { istanbulToday } from '../../shared/customer-profile';
import {
  priorYearRange,
  RECOVERY_TASK_ACTION,
  RECOVERY_TASK_TITLE,
  recoveryFollowupResultSchema,
  type recoveryFollowupRestoreSchema,
  type AnalysisMetric,
  type RenewalAnalysisCounts,
  type RenewalAnalysisQuery,
} from '../../shared/renewal-analysis';
import type { AuthenticatedUserContext } from '../auth/identity';
import { computePayloadHash } from '../mutations/canonical';
import { renewalReadFrom, renewalReadSelection } from './browsing';
import { readReceipt, RenewalCommandError } from './commands';
import { salesGate } from '../sales/service';
import {
  generalTaskReadSelection,
  readGeneralTask,
  writeGeneralTask,
} from '../tasks/general-commands';
import { generalTaskCancelled } from '../tasks/renewal-plan-source';
import { buildSafeAuditRecord } from '../mutations/audit';
import type { recoveryFollowupSchema } from '../../shared/renewal-analysis';

const day = 86_400_000;
const pageSize = 20;
const countColumns = `COUNT(CASE WHEN result IN ('OPEN','WON','LOST') THEN 1 END) AS total,
  COUNT(CASE WHEN result='WON' THEN 1 END) AS won,
  COUNT(CASE WHEN result='LOST' THEN 1 END) AS lost,
  COUNT(CASE WHEN result='OPEN' THEN 1 END) AS open,
  COUNT(CASE WHEN result='OPEN' AND overdue=1 THEN 1 END) AS overdue,
  COUNT(CASE WHEN result='VOIDED' THEN 1 END) AS voided,
  COUNT(CASE WHEN result='UNVERIFIED' THEN 1 END) AS unverified`;
const branchCounts = `SELECT branch_id AS id,branch AS name,${countColumns}
  FROM cohort GROUP BY branch_id ORDER BY total DESC,name,id`;
const metricConditions: Record<Exclude<AnalysisMetric, 'recovered' | 'unrecovered'>, string> = {
  total: "k.result IN ('OPEN','WON','LOST')",
  won: "k.result='WON'",
  lost: "k.result='LOST'",
  open: "k.result='OPEN'",
  overdue: "k.result='OPEN' AND k.overdue=1",
  voided: "k.result='VOIDED'",
  unverified: "k.result='UNVERIFIED'",
  closed: "k.result IN ('WON','LOST')",
  newPremium: 'EXISTS (SELECT 1 FROM new_premiums np WHERE np.renewal_id=k.id AND np.currency=?)',
  preservedPremium: "k.result='WON' AND k.old_currency=? AND k.old_minor IS NOT NULL",
  lostPremium: "k.result='LOST' AND k.old_currency=? AND k.old_minor IS NOT NULL",
};

// Integer quotient and remainder keep D1 sums and JS transport exact even when a total exceeds MAX_SAFE_INTEGER.
const sumParts = (column: string) =>
  `SUM(${column} / 1000000) AS major, SUM(${column} % 1000000) AS rest`;
type SumRow = { currency: string; major: number; rest: number };
function exactAmount(row: SumRow) {
  return {
    currency: row.currency,
    minor: (BigInt(row.major) * 1000000n + BigInt(row.rest)).toString(),
  };
}
type GroupRow = RenewalAnalysisCounts & { id: string; name: string };
type Named = Pick<GroupRow, 'id' | 'name'>;
function toGroup({ id, name, ...counts }: GroupRow) {
  return { id, name, counts };
}

function analysisSelection(
  scope: Awaited<ReturnType<typeof renewalReadSelection>>,
  db: D1Database,
  query: RenewalAnalysisQuery,
  today: string,
  lostOnly = false,
) {
  const where = [
    ...scope.where,
    `NOT (r.state='LOST' AND EXISTS (
 SELECT 1 FROM policy_lifecycle_targets target
 JOIN policy_cancellations sale ON sale.agency_id=target.agency_id AND sale.id=target.cancellation_id
 WHERE target.agency_id=r.agency_id AND target.renewal_id=r.id
 AND sale.policy_id=p.id AND sale.reason_code='VEHICLE_SOLD'))`,
  ];
  const values = [...scope.values];
  const byDueDate = query.period === 'due';
  if (byDueDate) {
    where.push('p.end_date>=?', 'p.end_date<=?');
    values.push(query.from, query.to);
  } else {
    where.push('r.closed_at>=?', 'r.closed_at<?');
    values.push(
      new Date(query.from + 'T00:00:00+03:00').toISOString(),
      new Date(Date.parse(query.to + 'T00:00:00+03:00') + day).toISOString(),
    );
  }
  where.push(
    "(r.state IN ('WON','LOST','VOIDED') OR (p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL))",
  );
  if (lostOnly) where.push("r.state='LOST'", 'c.archived_at IS NULL');
  const selected = [query.branch ? 'branch_id=?' : '', query.insurer ? 'insurer_id=?' : ''].filter(
    Boolean,
  );
  const selectionArgs = [
    ...values,
    ...[query.branch, query.insurer].filter((id) => id !== undefined),
  ];
  const successorConstraints = [
    scope.scopes['customer.read'] === 'ASSIGNED' ? 'AND nc.assignee_membership_id=k.actor_id' : '',
    scope.scopes['policy.read'] === 'ASSIGNED'
      ? 'AND (np.assignee_membership_id=k.actor_id OR nc.assignee_membership_id=k.actor_id)'
      : '',
    scope.health === null
      ? "AND nb.data_classification='GENERAL'"
      : "AND (nb.data_classification='GENERAL' OR EXISTS(SELECT 1 FROM membership_permissions hp WHERE hp.membership_id=k.actor_id AND hp.permission_code='sensitive.health.read' AND hp.scope='UNSCOPED'))",
    scope.health === 'ASSIGNED'
      ? "AND (nb.data_classification='GENERAL' OR np.assignee_membership_id=k.actor_id OR nc.assignee_membership_id=k.actor_id)"
      : '',
  ].join(' ');
  const eligible = `WITH eligible AS (
    SELECT r.id,r.agency_id,m.id AS actor_id,c.display_name AS customer,p.policy_number,p.end_date,
      p.customer_id,p.id AS policy_id,c.assignee_membership_id AS customer_assignee,
      r.closed_at,p.branch_id,b.name AS branch,p.insurer_id,i.name AS insurer,
      p.currency AS old_currency,p.gross_premium_minor AS old_minor,
      CASE WHEN lr.code='OTHER' AND r.loss_reason_notes='Neden belirtilmedi' THEN 'unspecified' ELSE COALESCE(lr.id,'unspecified') END AS reason_id,
      CASE WHEN lr.code='OTHER' AND r.loss_reason_notes='Neden belirtilmedi' THEN 'Neden belirtilmedi' ELSE COALESCE(lr.name,'Neden belirtilmedi') END AS reason,
      CASE WHEN lr.code='OTHER' AND r.state='LOST' THEN r.loss_reason_notes END AS loss_note,
      CASE WHEN p.end_date < ? THEN 1 ELSE 0 END AS overdue,
      CASE WHEN r.state='WON' AND NOT EXISTS (
        SELECT 1 FROM renewal_policy_links proof
        WHERE proof.agency_id=r.agency_id AND proof.renewal_id=r.id AND proof.status='ACTIVE'
      ) THEN 'UNVERIFIED'
      WHEN r.state IN ('WON','LOST','VOIDED') THEN r.state ELSE 'OPEN' END AS result
    ${renewalReadFrom}
    LEFT JOIN loss_reasons lr ON lr.agency_id=r.agency_id AND lr.id=r.loss_reason_id
    WHERE ${where.join(' AND ')}
  )`;
  const cohort = `${eligible}, cohort AS (
    SELECT * FROM eligible${selected.length ? ' WHERE ' + selected.join(' AND ') : ''}
  ), new_premiums AS (
    SELECT k.id AS renewal_id,l.currency,l.allocated_new_premium_minor AS minor
    FROM cohort k
    JOIN renewal_policy_links l ON l.agency_id=k.agency_id AND l.renewal_id=k.id AND l.status='ACTIVE'
    JOIN policies np ON np.agency_id=l.agency_id AND np.id=l.new_policy_id
    JOIN customers nc ON nc.agency_id=np.agency_id AND nc.id=np.customer_id
    JOIN insurance_branches nb ON nb.agency_id=np.agency_id AND nb.id=np.branch_id
    WHERE k.result='WON' ${successorConstraints}
  )`;
  return {
    byDueDate,
    prepare(sql: string, args: unknown[] = []) {
      return db.prepare(cohort + ' ' + sql).bind(today, ...selectionArgs, ...args);
    },
    options: db
      .prepare(
        eligible +
          `
      SELECT 'branch' AS kind,branch_id AS id,branch AS name FROM eligible GROUP BY branch_id
      UNION ALL SELECT 'insurer',insurer_id,insurer FROM eligible GROUP BY insurer_id
      ORDER BY name,id`,
      )
      .bind(today, ...values),
  };
}

function prepareRecovery(
  db: D1Database,
  scope: Awaited<ReturnType<typeof renewalReadSelection>>,
  query: RenewalAnalysisQuery,
  today: string,
  prior: NonNullable<ReturnType<typeof priorYearRange>>,
) {
  const loss = analysisSelection(scope, db, { ...query, ...prior }, today, true);
  const policyScope =
    scope.scopes['policy.read'] === 'ASSIGNED'
      ? 'AND (p.assignee_membership_id=k.actor_id OR k.customer_assignee=k.actor_id)'
      : '';
  const healthScope =
    scope.health === 'ASSIGNED'
      ? "AND (b.data_classification='GENERAL' OR p.assignee_membership_id=k.actor_id OR k.customer_assignee=k.actor_id)"
      : '';
  return (sql: string, values: unknown[] = []) =>
    loss.prepare(
      `
    , return_evidence AS (
      SELECT k.customer_id AS id,k.customer AS name,
        MIN(CASE WHEN p.start_date>=? AND p.start_date<=? THEN p.start_date END) AS startedOn
      FROM cohort k
      JOIN policies p ON p.agency_id=k.agency_id AND p.customer_id=k.customer_id
        AND p.branch_id=k.branch_id AND p.id<>k.policy_id
      JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id
      WHERE p.status='ACTIVE' AND p.archived_at IS NULL
        AND p.start_date<=?
        AND p.start_date>=k.end_date AND p.start_date>=date(k.closed_at,'+3 hours')
        ${policyScope} ${healthScope}
      GROUP BY k.customer_id,k.customer
    ), recovered AS (
      SELECT * FROM return_evidence WHERE startedOn IS NOT NULL
    ), unrecovered AS (
      SELECT k.* FROM cohort k WHERE NOT EXISTS(SELECT 1 FROM return_evidence e WHERE e.id=k.customer_id)
    ) ${sql}`,
      [query.from, query.to, today, ...values],
    );
}

function pendingRows(context: AuthenticatedUserContext) {
  const gate = salesGate(context, true, 'create');
  const restore = salesGate(context, true, 'shared-update');
  const followupGate = (sql: string) => `b.status='ACTIVE' AND EXISTS(
          SELECT 1 FROM (SELECT k.agency_id AS agency_id,b.data_classification) s
          JOIN customers c ON c.agency_id=s.agency_id AND c.id=k.customer_id
          JOIN agency_memberships m ON m.agency_id=s.agency_id AND m.id=k.actor_id
          JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id
          JOIN (SELECT k.actor_id AS assignee_membership_id) t
          WHERE ${sql}
        )`;
  return {
    args: [...gate.args, ...restore.args],
    sql: `
    , case_status AS (
      SELECT k.customer_id AS id,k.customer AS name,k.branch_id AS branchId,k.branch,k.policy_id AS policyId,
        date(k.closed_at,'+3 hours') AS lostOn,k.id AS renewalId,
        EXISTS(SELECT 1 FROM sales_cases s WHERE s.agency_id=k.agency_id AND s.customer_id=k.customer_id
          AND s.branch_id=k.branch_id AND s.context_kind='NEW_BUSINESS' AND s.result='OPEN')
        OR EXISTS(SELECT 1 FROM tasks t JOIN policies p ON p.agency_id=t.agency_id AND p.id=t.policy_id
          WHERE t.agency_id=k.agency_id AND t.customer_id=k.customer_id AND t.title='${RECOVERY_TASK_TITLE}'
          AND t.status='OPEN' AND p.branch_id=k.branch_id) AS already_open,
        last_task.completed_at AS last_closed,last_task.id AS closed_task_id,
        last_task.version AS closed_task_version,last_task.due_at AS closed_task_due_at,
        CASE WHEN last_task.id IS NULL THEN NULL WHEN ${generalTaskCancelled('last_task')}
          THEN 'CANCELLED' ELSE 'COMPLETED' END AS closed_status,
        EXISTS(SELECT 1 FROM sales_cases parent
          JOIN sales_case_result_revisions rev ON rev.agency_id=parent.agency_id AND rev.id=parent.current_result_id
          WHERE parent.agency_id=k.agency_id AND parent.renewal_id=k.id AND rev.exception_code='NO_FURTHER_CONTACT')
        OR EXISTS(SELECT 1 FROM tasks t
          JOIN policies p ON p.agency_id=t.agency_id AND p.id=t.policy_id
          JOIN audit_events ae ON ae.agency_id=t.agency_id AND ae.target_id=t.id AND ae.target_type='tasks'
          WHERE t.agency_id=k.agency_id AND t.customer_id=k.customer_id AND t.title='${RECOVERY_TASK_TITLE}'
            AND t.status='COMPLETED' AND p.branch_id=k.branch_id AND ae.outcome='SUCCESS'
            AND json_extract(ae.metadata_json,'$.reasonCode')='NO_FURTHER_CONTACT') AS opted_out,
        (${followupGate(gate.sql)}) AS can_plan,
        (last_task.id IS NOT NULL AND ${followupGate(restore.sql)}) AS can_restore
      FROM unrecovered k
      JOIN insurance_branches b ON b.agency_id=k.agency_id AND b.id=k.branch_id
      LEFT JOIN tasks last_task ON last_task.agency_id=k.agency_id AND last_task.id=(
        SELECT t.id FROM tasks t JOIN policies p ON p.agency_id=t.agency_id AND p.id=t.policy_id
        WHERE t.agency_id=k.agency_id AND t.customer_id=k.customer_id AND t.title='${RECOVERY_TASK_TITLE}'
          AND t.status='COMPLETED' AND p.branch_id=k.branch_id
        ORDER BY t.completed_at DESC,t.created_at DESC,t.id DESC LIMIT 1
      )
    ), ranked AS (
      SELECT *,MAX(opted_out) OVER (PARTITION BY id) AS opted_out_customer,
        ROW_NUMBER() OVER (PARTITION BY id ORDER BY already_open DESC,last_closed DESC,can_plan DESC,lostOn DESC,renewalId) AS position
      FROM case_status
    ), pending AS (
      SELECT id,name,branchId,branch,lostOn,policyId,can_plan,can_restore,
        closed_task_id,closed_task_version,closed_task_due_at,CASE WHEN opted_out_customer=1 THEN 'OPTED_OUT'
        WHEN already_open=1 THEN 'OPEN' WHEN closed_status IS NOT NULL THEN closed_status
        WHEN can_plan=1 THEN 'AVAILABLE' ELSE 'UNAVAILABLE' END AS followup
      FROM ranked WHERE position=1
    )`,
  };
}

export async function readRecoveryFollowup(
  context: AuthenticatedUserContext,
  db: D1Database,
  operationId: string,
) {
  const { active } = await renewalReadSelection(context, db);
  const receipt = await db
    .prepare(
      `SELECT o.response_body AS body,json_extract(a.metadata_json,'$.responseHash') AS hash
      FROM operation_receipts o JOIN audit_events a ON a.agency_id=o.agency_id AND a.correlation_id=o.id
      WHERE o.id=? AND o.agency_id=? AND o.actor_user_id=? AND o.actor_membership_id=?
      AND o.action=? AND o.status='COMPLETED' AND o.response_status=201 AND a.action=o.action AND a.outcome='SUCCESS'`,
    )
    .bind(operationId, active.agencyId, context.userId, active.id, RECOVERY_TASK_ACTION)
    .first<{ body: string; hash: string }>();
  if (!receipt) throw new RenewalCommandError('NOT_FOUND', 404);
  const result = recoveryFollowupResultSchema.parse(JSON.parse(receipt.body));
  if (result.operationId !== operationId || (await computePayloadHash(result)) !== receipt.hash)
    throw new RenewalCommandError('INVALID_RECOVERY_RECEIPT', 500);
  const task = await readGeneralTask(db, context, result.taskId);
  if (task.customerId !== result.customerId || task.title !== RECOVERY_TASK_TITLE || task.caseId)
    throw new RenewalCommandError('INVALID_RECOVERY_RECEIPT', 500);
  return result;
}

export async function restoreRecoveryFollowup(
  context: AuthenticatedUserContext,
  db: D1Database,
  input: z.infer<typeof recoveryFollowupRestoreSchema>,
  key: string,
) {
  const prior = priorYearRange(input.filters);
  if (!prior) throw new RenewalCommandError('INVALID_RECOVERY_FOLLOWUP', 400);
  const scope = await renewalReadSelection(context, db);
  const task = await readGeneralTask(db, context, input.taskId);
  if (task.customerId !== input.customerId) throw new RenewalCommandError('NOT_FOUND', 404);
  const recovery = prepareRecovery(db, scope, input.filters, istanbulToday(new Date()), prior);
  const pending = pendingRows(context);
  // Check the report cohort and the absence of an open replacement in the same batch as the update.
  const restriction = recovery(
    `${pending.sql}
    INSERT INTO d1_cas_assertions(id,expected,actual,failure_code)
    SELECT ?,1,EXISTS(SELECT 1 FROM pending WHERE id=? AND followup='CANCELLED'
      AND can_restore=1 AND closed_task_id=? AND closed_task_version=?),'BUSINESS_MUTATION_FAILED'`,
    [
      ...pending.args,
      crypto.randomUUID(),
      input.customerId,
      input.taskId,
      input.expectedTaskVersion,
    ],
  );
  return writeGeneralTask(
    db,
    context,
    input.taskId,
    'restore',
    {
      expectedTaskVersion: input.expectedTaskVersion,
      notes: null,
      reasonCode: 'RESTORED',
    },
    key,
    restriction,
  );
}

export async function planRecoveryFollowup(
  context: AuthenticatedUserContext,
  db: D1Database,
  input: z.infer<typeof recoveryFollowupSchema>,
  key: string,
) {
  const now = new Date();
  const today = istanbulToday(now);
  const prior = priorYearRange(input.filters);
  if (!prior || !Number.isFinite(Date.parse(input.dueAt)))
    throw new RenewalCommandError('INVALID_RECOVERY_FOLLOWUP', 400);
  const scope = await renewalReadSelection(context, db);
  const { active } = scope;
  const hash = await computePayloadHash({ action: RECOVERY_TASK_ACTION, input });
  async function replay() {
    const receipt = await readReceipt(db, active, context.userId, key);
    if (!receipt) return null;
    if (receipt.action !== RECOVERY_TASK_ACTION || receipt.payload_fingerprint !== hash)
      throw new RenewalCommandError('IDEMPOTENCY_CONFLICT');
    return { data: await readRecoveryFollowup(context, db, receipt.id), replayed: true };
  }
  const existing = await replay();
  if (existing) return existing;
  const recovery = prepareRecovery(db, scope, input.filters, today, prior);
  const pending = pendingRows(context);
  const result = {
    operationId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
    customerId: input.customerId,
    dueAt: input.dueAt,
  };
  const at = now.toISOString();
  const create = recovery(
    `${pending.sql}
      INSERT INTO tasks(id,agency_id,customer_id,policy_id,kind,title,due_at,assignee_membership_id,
        actor_kind,created_by_user_id,created_by_membership_id,created_at,updated_at)
      SELECT ?,?,id,policyId,'GENERAL',?,?,?,'USER',?,?,?,?
      FROM pending WHERE id=? AND branchId=? AND can_plan=1 AND followup IN ('AVAILABLE','COMPLETED','CANCELLED')
        AND ?>strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [
      ...pending.args,
      result.taskId,
      active.agencyId,
      RECOVERY_TASK_TITLE,
      input.dueAt,
      active.id,
      context.userId,
      active.id,
      at,
      at,
      input.customerId,
      input.branchId,
      input.dueAt,
    ],
  );
  const audit = buildSafeAuditRecord({
    agencyId: active.agencyId,
    actorUserId: context.userId,
    actorMembershipId: active.id,
    action: RECOVERY_TASK_ACTION,
    targetType: 'tasks',
    targetId: result.taskId,
    correlationId: result.operationId,
    idempotencyKey: key,
    outcome: 'SUCCESS',
    metadata: { responseHash: await computePayloadHash(result) },
    createdAt: at,
  });
  try {
    await db.batch([
      create,
      db
        .prepare('INSERT INTO d1_cas_assertions(id,expected,actual) VALUES(?,1,changes())')
        .bind(crypto.randomUUID()),
      db
        .prepare(
          `INSERT INTO operation_receipts(id,agency_id,actor_user_id,actor_membership_id,action,
        idempotency_key,payload_fingerprint,status,response_status,response_body,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'COMPLETED',201,?,?,?)`,
        )
        .bind(
          result.operationId,
          active.agencyId,
          context.userId,
          active.id,
          RECOVERY_TASK_ACTION,
          key,
          hash,
          JSON.stringify(result),
          at,
          at,
        ),
      db
        .prepare(
          `INSERT INTO audit_events(id,agency_id,actor_user_id,actor_membership_id,action,target_type,
        target_id,correlation_id,idempotency_key,outcome,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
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
    ]);
  } catch (error) {
    if (
      /OPTIMISTIC_CONCURRENCY|operation_receipts.*UNIQUE|UNIQUE.*operation_receipts/.test(
        String(error),
      )
    ) {
      const saved = await replay();
      if (saved) return saved;
      throw new RenewalCommandError('CONFLICT');
    }
    throw error;
  }
  return { data: result, replayed: false };
}

export async function readRenewalAnalysis(
  context: AuthenticatedUserContext,
  db: D1Database,
  query: RenewalAnalysisQuery,
  now = new Date(),
) {
  const scope = await renewalReadSelection(context, db);
  const today = istanbulToday(now);
  const prior = priorYearRange(query);
  const recovery = prior ? prepareRecovery(db, scope, query, today, prior) : null;
  const selection = analysisSelection(scope, db, query, today);
  const { prepare } = selection;
  if (query.metric) {
    const { cursor, ...filters } = query;
    const binding = await computePayloadHash({
      filters,
      agency: scope.active.agencyId,
      member: scope.active.id,
      user: context.userId,
      version: scope.active.permissionVersion,
      today,
    });
    if (query.metric === 'recovered' || query.metric === 'unrecovered') {
      const after = cursor ? decodeCursor(cursor, binding) : null;
      if (!recovery) return { items: [], nextCursor: null };
      const pending = query.metric === 'unrecovered' ? pendingRows(context) : null;
      const taskAccess = pending ? generalTaskReadSelection(context) : null;
      const sortField = pending ? 'lostOn' : 'startedOn';
      const boundary = after ? `WHERE (${sortField},id)>(?,?)` : '';
      const { results, success } = await recovery(
        `${pending?.sql ?? ''} SELECT ${
          taskAccess
            ? `id,name,branchId,branch,lostOn,followup,can_plan AS canPlan,
          CASE WHEN followup='OPEN' THEN (SELECT t.id ${taskAccess.from}
            WHERE ${taskAccess.sql} AND t.customer_id=pending.id AND pb.id=pending.branchId
              AND t.status='OPEN' AND t.title='${RECOVERY_TASK_TITLE}' AND s.id IS NULL
            ORDER BY t.created_at DESC,t.id DESC LIMIT 1) END AS openTaskId,
          CASE WHEN followup='CANCELLED' AND can_restore=1 THEN closed_task_id END AS restoreTaskId,
          CASE WHEN followup='CANCELLED' AND can_restore=1 THEN closed_task_version END AS restoreTaskVersion,
          CASE WHEN followup='CANCELLED' AND can_restore=1 THEN closed_task_due_at END AS restoreDueAt`
            : 'id,name,startedOn'
        } FROM ${pending ? 'pending' : 'recovered'} ${boundary}
          ORDER BY ${sortField},id LIMIT ${pageSize + 1}`,
        [
          ...(pending?.args ?? []),
          ...(taskAccess?.args ?? []),
          ...(after ? [after.at, after.id] : []),
        ],
      ).all<{ id: string; name: string } & Record<'startedOn' | 'lostOn', string>>();
      if (!success) throw new RenewalCommandError('QUERY_FAILED', 500);
      const items = results.slice(0, pageSize);
      const last = items.at(-1);
      return {
        items,
        nextCursor:
          results.length > pageSize && last
            ? btoa(JSON.stringify({ at: last[sortField], id: last.id, binding }))
            : null,
      };
    }
    const conditions = [metricConditions[query.metric]];
    const args: unknown[] = query.currency ? [query.currency] : [];
    if (query.reason) {
      conditions.push('k.reason_id=?');
      args.push(query.reason);
    }
    const sort = selection.byDueDate ? 'k.end_date' : 'k.closed_at';
    if (cursor) {
      const decoded = decodeCursor(cursor, binding);
      conditions.push(`(${sort},k.id)>(?,?)`);
      args.push(decoded.at, decoded.id);
    }
    const { results, success } = await prepare(
      `
      SELECT k.id,k.customer,k.policy_number AS policyNumber,k.branch,k.insurer,
        k.end_date AS dueOn,k.closed_at AS closedAt,k.result,
        CASE WHEN k.result='LOST' THEN k.reason END AS lossReason,
        ${query.reason ? 'k.loss_note' : 'NULL'} AS lossNote,
        ${sort} AS sorting
      FROM cohort k WHERE ${conditions.join(' AND ')} ORDER BY ${sort},k.id LIMIT ${pageSize + 1}
    `,
      args,
    ).all<{ id: string; sorting: string } & Record<string, unknown>>();
    if (!success) throw new RenewalCommandError('QUERY_FAILED', 500);
    const items = results.slice(0, pageSize);
    const last = items.at(-1);
    return {
      items: items.map(({ sorting: _sorting, ...item }) => item),
      nextCursor:
        results.length > pageSize && last
          ? btoa(JSON.stringify({ at: last.sorting, id: last.id, binding }))
          : null,
    };
  }
  const comparison = prior ? analysisSelection(scope, db, { ...query, ...prior }, today) : null;
  const data = await db.batch([
    prepare(`SELECT ${countColumns} FROM cohort`),
    prepare(branchCounts),
    prepare(`SELECT insurer_id AS id,insurer AS name,${countColumns}
      FROM cohort GROUP BY insurer_id ORDER BY total DESC,name,id`),
    selection.options,
    prepare(`SELECT reason_id AS id,reason AS name,old_currency AS currency,
      COUNT(*) AS count,${sumParts('old_minor')} FROM cohort WHERE result='LOST'
      GROUP BY reason_id,old_currency ORDER BY name,id,currency`),
    prepare(`SELECT result,old_currency AS currency,${sumParts('old_minor')}
      FROM cohort WHERE result IN ('WON','LOST') AND old_minor IS NOT NULL
      GROUP BY result,old_currency ORDER BY old_currency`),
    prepare(
      `SELECT currency,${sumParts('minor')} FROM new_premiums GROUP BY currency ORDER BY currency`,
    ),
    ...(comparison ? [comparison.prepare(branchCounts)] : []),
    ...(recovery
      ? [
          recovery(`SELECT (SELECT COUNT(*) FROM recovered) AS count,
      (SELECT COUNT(DISTINCT customer_id) FROM unrecovered) AS pendingCount`),
        ]
      : []),
  ]);
  if (data.some((result) => !result.success)) throw new RenewalCommandError('QUERY_FAILED', 500);
  const [
    total,
    branches,
    insurers,
    options,
    lost,
    oldAmounts,
    newAmounts,
    priorBranches,
    recovered,
  ] = data;
  const reasons = new Map<
    string,
    Named & { count: number; amounts: ReturnType<typeof exactAmount>[] }
  >();
  for (const row of lost!.results as (Named & SumRow & { count: number })[]) {
    const group = reasons.get(row.id) ?? { id: row.id, name: row.name, count: 0, amounts: [] };
    group.count += row.count;
    group.amounts.push(exactAmount(row));
    reasons.set(row.id, group);
  }
  const previous = oldAmounts!.results as (SumRow & { result: string })[];
  const available = options!.results as (Named & { kind: string })[];
  return {
    counts: total!.results[0],
    branches: (branches!.results as GroupRow[]).map(toGroup),
    previous:
      prior && priorBranches
        ? { ...prior, branches: (priorBranches.results as GroupRow[]).map(toGroup) }
        : null,
    recoveredCustomers: recovered ? (recovered.results[0] as { count: number }).count : null,
    unrecoveredCustomers: recovered
      ? (recovered.results[0] as { pendingCount: number }).pendingCount
      : null,
    insurers: (insurers!.results as GroupRow[]).map(toGroup),
    branchOptions: available
      .filter(({ kind }) => kind === 'branch')
      .map(({ id, name }) => ({ id, name })),
    insurerOptions: available
      .filter(({ kind }) => kind === 'insurer')
      .map(({ id, name }) => ({ id, name })),
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count),
    premiums: {
      newPremium: (newAmounts!.results as SumRow[]).map(exactAmount),
      preservedPremium: previous.filter(({ result }) => result === 'WON').map(exactAmount),
      lostPremium: previous.filter(({ result }) => result === 'LOST').map(exactAmount),
    },
    timestamp: now.toISOString(),
  };
}

const cursorSchema = z.strictObject({
  at: z.string().min(10).max(32),
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  binding: z.string().length(64),
});
function decodeCursor(cursor: string, binding: string) {
  try {
    const value = cursorSchema.parse(JSON.parse(atob(cursor)));
    if (value.binding === binding) return value;
  } catch {
    // Invalid or stale cursor.
  }
  throw new RenewalCommandError('INVALID_CURSOR', 400);
}
