import { z } from 'zod';
import { customerHistoryEntry } from '../../shared/customer-history';
import { linkedInteractionNoteSuffix } from '../../shared/renewal-interaction';
import type { AuthenticatedUserContext } from '../auth/identity';
import { computePayloadHash } from '../mutations/canonical';
import { renewalSourceJoins, renewalSourceReadGate } from '../sales/renewal-source';
import { salesGate } from '../sales/service';
import {
  laterPlanAuditAction,
  renewalPlanMemberGrants,
  renewalPlanSource,
  renewalTaskCancelled,
  renewalTaskRestorable,
} from '../tasks/renewal-plan-source';
import { CustomerNoteError, readCustomerScopedRows } from './notes';

const kinds = ['NOTE', 'PRICE', 'QUOTE', 'POLICY', 'AMENDMENT', 'INTERACTION'] as const;
const querySchema = z.object({ cursor: z.string().max(1200).optional() }).strict();
const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const pageSize = 20;

function grant(
  code: 'policy.read' | 'renewal.read' | 'quote.read' | 'interaction.read',
  assigned: string,
) {
  return `(m.type='OWNER' OR EXISTS(SELECT 1 FROM membership_permissions g
    WHERE g.membership_id=m.id AND g.permission_code='${code}'
      AND (g.scope='AGENCY' OR (g.scope='ASSIGNED' AND (${assigned} OR c.assignee_membership_id=m.id)))))`;
}
const health = `(b.data_classification='GENERAL' OR (b.data_classification='HEALTH'
  AND EXISTS(SELECT 1 FROM membership_permissions g WHERE g.membership_id=m.id
    AND g.permission_code='sensitive.health.read' AND g.scope='UNSCOPED')))`;
const policyRead = grant('policy.read', 'p.assignee_membership_id=m.id');
const renewalRead = grant('renewal.read', 'r.assignee_membership_id=m.id');
const quoteRead = grant('quote.read', 'r.assignee_membership_id=m.id');
const interactionRead = grant('interaction.read', 'r.assignee_membership_id=m.id');
const activeRenewal = `r.closed_at IS NULL AND r.state NOT IN ('WON','LOST','VOIDED')
  AND p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL`;
// The receipt lookup covers a write by an older Worker during a mixed-version rollout.
const interactionFollowupTask = `COALESCE(
  (SELECT link.task_id FROM renewal_interaction_followups link
   WHERE link.agency_id=x.agency_id AND link.interaction_id=x.id),
  (SELECT legacy.id FROM audit_events a
   JOIN operation_receipts receipt ON receipt.agency_id=a.agency_id
     AND receipt.actor_user_id=a.actor_user_id AND receipt.actor_membership_id=a.actor_membership_id
     AND receipt.idempotency_key=a.idempotency_key AND receipt.action='renewal.interaction.create'
     AND receipt.status='COMPLETED' AND receipt.created_at=a.created_at
     AND json_extract(receipt.response_body,'$.interactionId')=x.id
     AND json_extract(receipt.response_body,'$.renewalId')=r.id
   JOIN tasks legacy ON legacy.agency_id=x.agency_id AND legacy.renewal_id=r.id AND legacy.customer_id=c.id
     AND legacy.id=json_extract(receipt.response_body,'$.followup.replacementTaskId')
     AND legacy.kind='RENEWAL_FOLLOWUP' AND legacy.created_at=receipt.created_at
   WHERE a.actor_membership_id=x.actor_membership_id AND a.created_at=x.created_at
     AND a.agency_id=x.agency_id AND a.actor_user_id=x.actor_user_id
     AND a.action='renewal.interaction.created' AND a.outcome='SUCCESS'
     AND a.target_type='renewal_opportunities' AND a.target_id=r.id)
)`;
function taskRead(task: 't' | 'planned') {
  return `(m.type='OWNER' OR (${task}.assignee_membership_id=m.id AND EXISTS(
    SELECT 1 FROM membership_permissions g WHERE g.membership_id=m.id
      AND g.permission_code='task.read' AND g.scope IN ('AGENCY','ASSIGNED'))))`;
}
function openTask(task: 't' | 'planned') {
  return `${task}.status='OPEN' AND ${task}.assignee_membership_id IS r.assignee_membership_id
    AND ${activeRenewal}`;
}
function taskContext(task: 't' | 'planned' | 'source') {
  return `json_object('renewalId',r.id,'renewalVersion',r.version,
    'taskId',${task}.id,'taskVersion',${task}.version,'dueAt',${task}.due_at)`;
}
function canUpdateTask(task: 't' | 'planned') {
  return `(m.type='OWNER' OR
    (${task}.assignee_membership_id=m.id AND EXISTS(SELECT 1 FROM membership_permissions g
      WHERE g.membership_id=m.id AND g.permission_code='task.update'
        AND g.scope IN ('AGENCY','ASSIGNED'))))`;
}
function editableTask(task: 't' | 'planned') {
  return `CASE WHEN ${openTask(task)} AND ${canUpdateTask(task)} THEN ${taskContext(task)} END`;
}
function restorableTask(task: 't' | 'planned') {
  return `CASE WHEN ${activeRenewal} AND ${task}.assignee_membership_id IS r.assignee_membership_id
    AND ${renewalTaskRestorable(task)} AND ${canUpdateTask(task)} THEN ${taskContext(task)} END`;
}

export async function listCustomerHistory(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  input: unknown,
) {
  const query = querySchema.safeParse(input);
  if (!key.safeParse(customerId).success || !query.success)
    throw new CustomerNoteError('VALIDATION_ERROR', 400);
  const member = context.memberships[0];
  if (!member) throw new CustomerNoteError('NOT_FOUND', 404);
  const binding = await computePayloadHash({
    customerId,
    userId: context.userId,
    identityId: context.identityId,
    agencyId: member.agencyId,
    membershipId: member.id,
    permissionVersion: member.permissionVersion,
  });
  let cursor: [string, string, (typeof kinds)[number], string] | undefined;
  if (query.data.cursor) {
    try {
      cursor = z
        .tuple([z.literal(binding), z.iso.datetime(), z.enum(kinds), key])
        .parse(JSON.parse(atob(query.data.cursor)));
    } catch {
      throw new CustomerNoteError('INVALID_CURSOR', 400);
    }
  }
  // D1 caps each compound SELECT at five terms.
  // The interaction receipt ties each follow-up to the exact write, even after a later replacement.
  const rows = await readCustomerScopedRows<Record<string, unknown>>(
    db,
    context,
    customerId,
    (scope) => {
      const active = scope.memberships[0]!;
      const sales = salesGate(scope, false, false, true);
      return db
        .prepare(
          `WITH target AS (
      SELECT c.* FROM customers c WHERE c.agency_id=? AND c.id=?
    ), permitted_policies AS (
      SELECT p.*,i.name AS insurerName FROM target c
      JOIN policies p ON p.agency_id=c.agency_id AND p.customer_id=c.id
      JOIN agency_memberships m ON m.agency_id=c.agency_id AND m.id=?
      JOIN insurers i ON i.agency_id=p.agency_id AND i.id=p.insurer_id
      JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id
      WHERE ${policyRead} AND ${health}
    ), communication_entries(kind,id,occurredAt,label,content,amountMinor,currency,policyId,policyNumber,
        caseId,renewalId,effectiveDate,status,archived,outcome,contactName,followup) AS (
      SELECT 'NOTE',n.id,strftime('%Y-%m-%dT%H:%M:%fZ',n.created_at),n.author_name,n.content,
        NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
      FROM target c JOIN customer_notes n ON n.agency_id=c.agency_id AND n.customer_id=c.id
      UNION ALL
      SELECT 'INTERACTION',x.id,strftime('%Y-%m-%dT%H:%M:%fZ',x.occurred_at),NULL,
        CASE WHEN x.outcome='NOTE' THEN x.note ELSE attached.note END,
        NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,x.outcome,
        NULLIF(trim(contact.first_name || ' ' || contact.last_name),''),
        (SELECT json_object(
          'dueAt',t.due_at,
          'status',CASE WHEN ${renewalTaskCancelled('t')} THEN 'CANCELLED' ELSE t.status END,
          'cancelledTaskId',CASE WHEN ${renewalTaskCancelled('t')} THEN t.id END,
          'taskId',CASE WHEN ${openTask('t')} THEN t.id END,
          'edit',${editableTask('t')},
          'restore',${restorableTask('t')},
          'planned',CASE WHEN planned.id IS NOT NULL AND ${taskRead('planned')} THEN json_object(
            'dueAt',planned.due_at,
            'status',CASE WHEN ${renewalTaskCancelled('planned')} THEN 'CANCELLED' ELSE planned.status END,
            'cancelledTaskId',CASE WHEN ${renewalTaskCancelled('planned')} THEN planned.id END,
            'taskId',CASE WHEN ${openTask('planned')} THEN planned.id END,
            'edit',${editableTask('planned')},
            'restore',${restorableTask('planned')}
          ) END,
          'planFrom',CASE WHEN ${activeRenewal} AND source.assignee_membership_id IS r.assignee_membership_id
            AND ${renewalPlanSource('source')} AND (m.type='OWNER' OR (
              source.assignee_membership_id=m.id AND ${renewalPlanMemberGrants('m.id')}
            )) THEN ${taskContext('source')} END
        )
        FROM tasks t
        LEFT JOIN tasks planned ON planned.agency_id=t.agency_id AND planned.id=(
          WITH RECURSIVE chain(id,completedAt,createdAt,depth) AS (
            SELECT t.id,t.completed_at,t.created_at,0
            UNION ALL
            SELECT next.id,next.completed_at,next.created_at,chain.depth+1
            FROM chain JOIN tasks next ON next.agency_id=t.agency_id AND next.customer_id=t.customer_id
              AND next.renewal_id=t.renewal_id AND next.kind='RENEWAL_FOLLOWUP'
              AND next.created_at>=chain.completedAt AND next.id<>chain.id
            JOIN audit_events plan ON plan.agency_id=next.agency_id AND plan.target_id=next.id
              AND plan.target_type='tasks' AND plan.action='${laterPlanAuditAction}'
              AND plan.outcome='SUCCESS' AND plan.created_at=next.created_at
              AND plan.actor_membership_id=next.created_by_membership_id
              AND json_extract(plan.metadata_json,'$.referenceId')=chain.id
          )
          SELECT id FROM chain WHERE depth>0 ORDER BY depth DESC,createdAt DESC,id DESC LIMIT 1
        )
        JOIN tasks source ON source.agency_id=t.agency_id AND source.id=COALESCE(planned.id,t.id)
        WHERE t.agency_id=x.agency_id AND t.renewal_id=r.id AND t.customer_id=c.id
          AND t.kind='RENEWAL_FOLLOWUP' AND t.id=${interactionFollowupTask}
          AND ${taskRead('t')}
        )
      FROM target c JOIN permitted_policies p ON p.agency_id=c.agency_id AND p.customer_id=c.id
      JOIN agency_memberships m ON m.agency_id=c.agency_id AND m.id=?
      JOIN renewal_opportunities r ON r.agency_id=p.agency_id AND r.expiring_policy_id=p.id
      JOIN renewal_interactions x ON x.agency_id=r.agency_id AND x.renewal_id=r.id AND x.customer_id=c.id
      LEFT JOIN company_contacts contact ON contact.agency_id=x.agency_id
        AND contact.customer_id=x.customer_id AND contact.id=x.company_contact_id
      LEFT JOIN renewal_interactions attached ON x.outcome<>'NOTE' AND attached.id=x.id||'${linkedInteractionNoteSuffix}'
        AND attached.agency_id=x.agency_id AND attached.renewal_id=x.renewal_id
        AND attached.customer_id=x.customer_id AND attached.occurred_at=x.occurred_at
        AND attached.company_contact_id IS x.company_contact_id AND attached.outcome='NOTE'
      WHERE ${renewalRead} AND ${interactionRead}
        AND NOT (x.outcome='NOTE' AND EXISTS (
          SELECT 1 FROM renewal_interactions original
          WHERE original.id=substr(x.id,1,length(x.id)-${linkedInteractionNoteSuffix.length})
            AND x.id=original.id||'${linkedInteractionNoteSuffix}'
            AND original.agency_id=x.agency_id AND original.renewal_id=x.renewal_id
            AND original.customer_id=x.customer_id AND original.occurred_at=x.occurred_at
            AND original.company_contact_id IS x.company_contact_id AND original.outcome<>'NOTE'
        ))

    ), entries(kind,id,occurredAt,label,content,amountMinor,currency,policyId,policyNumber,
        caseId,renewalId,effectiveDate,status,archived,outcome,contactName,followup) AS (
      SELECT * FROM communication_entries
      UNION ALL
      SELECT 'POLICY',p.id,strftime('%Y-%m-%dT%H:%M:%fZ',p.created_at),p.insurerName,NULL,
        p.gross_premium_minor,p.currency,p.id,p.policy_number,NULL,NULL,NULL,p.status,p.archived_at IS NOT NULL,NULL,NULL,NULL
      FROM permitted_policies p
      UNION ALL
      SELECT 'AMENDMENT',x.id,strftime('%Y-%m-%dT%H:%M:%fZ',x.created_at),x.external_reference,x.description,
        x.premium_difference_minor,x.currency,p.id,p.policy_number,NULL,NULL,x.effective_date,NULL,NULL,NULL,NULL,NULL
      FROM permitted_policies p JOIN policy_amendments x ON x.agency_id=p.agency_id AND x.policy_id=p.id
      UNION ALL
      SELECT 'QUOTE',v.id,strftime('%Y-%m-%dT%H:%M:%fZ',v.created_at),i.name,NULL,
        v.gross_premium_minor,v.currency,NULL,NULL,NULL,r.id,NULL,NULL,NULL,NULL,NULL,NULL
      FROM target c JOIN permitted_policies p ON p.agency_id=c.agency_id AND p.customer_id=c.id
      JOIN agency_memberships m ON m.agency_id=c.agency_id AND m.id=?
      JOIN renewal_opportunities r ON r.agency_id=p.agency_id AND r.expiring_policy_id=p.id
      JOIN renewal_quotes q ON q.agency_id=r.agency_id AND q.renewal_id=r.id
      JOIN renewal_quote_versions v ON v.agency_id=q.agency_id AND v.quote_id=q.id
      JOIN insurers i ON i.agency_id=v.agency_id AND i.id=v.insurer_id
      WHERE ${renewalRead} AND ${quoteRead}
      UNION ALL
      SELECT 'PRICE',v.id,strftime('%Y-%m-%dT%H:%M:%fZ',v.created_at),i.name,NULL,
        v.amount_minor,v.currency,NULL,NULL,s.id,NULL,NULL,NULL,NULL,NULL,NULL,NULL
      FROM target c JOIN sales_cases s ON s.agency_id=c.agency_id AND s.customer_id=c.id
      JOIN insurance_branches b ON b.agency_id=s.agency_id AND b.id=s.branch_id
      JOIN agency_memberships m ON m.agency_id=s.agency_id
      JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=s.agency_id ${renewalSourceJoins}
      JOIN sales_prices sp ON sp.agency_id=s.agency_id AND sp.case_id=s.id
      JOIN sales_price_revisions v ON v.agency_id=sp.agency_id AND v.price_id=sp.id
      JOIN insurers i ON i.agency_id=sp.agency_id AND i.id=sp.insurer_id
      WHERE ${sales.sql} AND ${renewalSourceReadGate}
    )
    SELECT * FROM entries WHERE occurredAt IS NOT NULL
    ${cursor ? 'AND (occurredAt,kind,id)<(?,?,?)' : ''}
    ORDER BY occurredAt DESC,kind DESC,id DESC LIMIT ?`,
        )
        .bind(
          active.agencyId,
          customerId,
          active.id,
          active.id,
          active.id,
          ...sales.args,
          ...(cursor ? cursor.slice(1) : []),
          pageSize + 1,
        );
    },
  );
  const items = rows.slice(0, pageSize).map((row) =>
    customerHistoryEntry.parse({
      ...row,
      ...(row.kind === 'POLICY' ? { archived: row.archived === 1 } : {}),
      ...(typeof row.followup === 'string'
        ? { followup: JSON.parse(row.followup) as unknown }
        : {}),
    }),
  );
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > pageSize && last
        ? btoa(JSON.stringify([binding, last.occurredAt, last.kind, last.id]))
        : null,
  };
}
