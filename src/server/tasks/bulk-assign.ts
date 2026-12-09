// O4 — Sahibin seçtiği yenileme takiplerini tek işlemde bir çalışana ataması.
// Tek D1 batch: yetki + hedef uygunluğu + sürüm (CAS) + makbuz + tek denetim kaydı. Biri tutmazsa hiçbiri yazılmaz.
// Öğeler tek JSON parametresinde gider (json_each): D1'in deyim başına 100 parametre sınırı aşılmaz.
import { z } from 'zod';
import type { AuthenticatedUserContext } from '../auth/identity';
import { OptimisticConcurrencyError } from '../db/optimistic';
import { buildSafeAuditRecord } from '../mutations/audit';
import { computePayloadHash } from '../mutations/canonical';
import { IdempotencyConflictError } from '../mutations/idempotency';
import {
  TaskConstraintError,
  TaskForbiddenError,
  TaskNotFoundError,
  TaskValidationError,
} from './errors';

export const BULK_ASSIGN_MAX_ITEMS = 500;
const ACTION = 'renewal.task.bulk_assign';
const AUDIT_ACTION = 'renewal.task.bulk_assigned';

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((v) => v === v.trim(), 'ID_WHITESPACE');
const version = z.number().int().min(1).max(1_000_000_000);

export const bulkAssignSchema = z
  .strictObject({
    assigneeMembershipId: id,
    items: z
      .array(
        z.strictObject({
          renewalId: id,
          taskId: id,
          expectedRenewalVersion: version,
          expectedTaskVersion: version,
        }),
      )
      .min(1)
      .max(BULK_ASSIGN_MAX_ITEMS),
  })
  .superRefine((value, ctx) => {
    const renewals = new Set(value.items.map((i) => i.renewalId));
    const tasks = new Set(value.items.map((i) => i.taskId));
    if (renewals.size !== value.items.length || tasks.size !== value.items.length)
      ctx.addIssue({ code: 'custom', message: 'DUPLICATE_ITEM' });
  });
export type BulkAssignInput = z.infer<typeof bulkAssignSchema>;

export interface BulkAssignResultDto {
  readonly assigneeMembershipId: string;
  readonly count: number;
  readonly updatedAt: string;
  readonly items: ReadonlyArray<{
    readonly renewalId: string;
    readonly taskId: string;
    readonly renewalVersion: number;
    readonly taskVersion: number;
  }>;
}

interface Actor {
  readonly db: D1Database;
  readonly agencyId: string;
  readonly actorUserId: string;
  readonly actorMembershipId: string;
  readonly actorIdentityId: string;
  readonly permissionVersion: number;
}

function cas(db: D1Database, expected: number, code: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code) SELECT ?,?,changes(),?`,
    )
    .bind(crypto.randomUUID(), expected, code);
}

/** Etkin, kimliği doğrulanmış, izin sürümü güncel OWNER. */
function actorAuthority(actor: Actor): D1PreparedStatement {
  return actor.db
    .prepare(
      `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code)
       SELECT ?,1,CASE WHEN EXISTS(
         SELECT 1 FROM agency_memberships m
         JOIN users u ON u.id=m.user_id
         JOIN agencies a ON a.id=m.agency_id
         WHERE m.id=? AND m.agency_id=? AND m.user_id=? AND m.type='OWNER' AND m.status='ACTIVE'
           AND u.status='ACTIVE' AND a.status='ACTIVE' AND m.permission_version=?
           AND EXISTS(SELECT 1 FROM auth_identities ai
             WHERE ai.id=? AND ai.user_id=u.id AND ai.status='ACTIVE')
       ) THEN 1 ELSE 0 END,'MEMBERSHIP_PERMISSION_NOT_FOUND'`,
    )
    .bind(
      crypto.randomUUID(),
      actor.actorMembershipId,
      actor.agencyId,
      actor.actorUserId,
      actor.permissionVersion,
      actor.actorIdentityId,
    );
}

const itemJoin = `
  FROM json_each(?) j
  JOIN tasks t ON t.agency_id=? AND t.id=json_extract(j.value,'$.t')
    AND t.renewal_id=json_extract(j.value,'$.r') AND t.kind='RENEWAL_FOLLOWUP'
  JOIN renewal_opportunities r ON r.agency_id=t.agency_id AND r.id=t.renewal_id
  JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.expiring_policy_id
  JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id
  JOIN customers c ON c.agency_id=t.agency_id AND c.id=t.customer_id`;

/** Sağlık branşındaki takipleri yalnız sağlık okuma yetkisi olan sahip atayabilir. */
function actorHealthAuthority(actor: Actor, json: string, count: number): D1PreparedStatement {
  return actor.db
    .prepare(
      `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code)
       SELECT ?,?,(SELECT count(*) ${itemJoin}
         WHERE b.data_classification='GENERAL' OR EXISTS(
           SELECT 1 FROM membership_permissions hr
           WHERE hr.membership_id=? AND hr.permission_code='sensitive.health.read'
             AND hr.scope='UNSCOPED')),'MEMBERSHIP_PERMISSION_NOT_FOUND'`,
    )
    .bind(crypto.randomUUID(), count, json, actor.agencyId, actor.actorMembershipId);
}

/** Hedef çalışan her takip için tekli atamadaki uygunluk kuralını sağlar. */
function targetEligibility(
  actor: Actor,
  json: string,
  count: number,
  target: string,
): D1PreparedStatement {
  return actor.db
    .prepare(
      `INSERT INTO d1_cas_assertions(id,expected,actual,failure_code)
       SELECT ?,?,(SELECT count(*) ${itemJoin}
         JOIN agency_memberships target ON target.agency_id=t.agency_id AND target.id=?
         JOIN users tu ON tu.id=target.user_id
         JOIN agencies ta ON ta.id=target.agency_id
         WHERE target.status='ACTIVE' AND tu.status='ACTIVE' AND ta.status='ACTIVE'
           AND EXISTS(SELECT 1 FROM auth_identities ti WHERE ti.user_id=tu.id AND ti.status='ACTIVE')
           AND (b.data_classification='GENERAL' OR EXISTS(
             SELECT 1 FROM membership_permissions th WHERE th.membership_id=target.id
               AND th.permission_code='sensitive.health.read' AND th.scope='UNSCOPED'))
           AND (target.type='OWNER' OR (
             EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=target.id
               AND x.permission_code='task.read' AND x.scope IN ('AGENCY','ASSIGNED'))
             AND EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=target.id
               AND x.permission_code='renewal.read' AND x.scope IN ('AGENCY','ASSIGNED'))
             AND EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=target.id
               AND x.permission_code='customer.read'
               AND (x.scope='AGENCY' OR (x.scope='ASSIGNED' AND c.assignee_membership_id=target.id)))
             AND EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=target.id
               AND x.permission_code='policy.read'
               AND (x.scope='AGENCY' OR (x.scope='ASSIGNED'
                 AND (p.assignee_membership_id=target.id OR c.assignee_membership_id=target.id))))
           ))),'BUSINESS_MUTATION_FAILED'`,
    )
    .bind(crypto.randomUUID(), count, json, actor.agencyId, target);
}

function renewalUpdate(actor: Actor, json: string, target: string, now: string) {
  return actor.db
    .prepare(
      `UPDATE renewal_opportunities
       SET assignee_membership_id=?,version=version+1,updated_at=?
       WHERE agency_id=? AND closed_at IS NULL AND state NOT IN ('WON','LOST','VOIDED')
         AND EXISTS(SELECT 1 FROM json_each(?) j
           WHERE json_extract(j.value,'$.r')=renewal_opportunities.id
             AND json_extract(j.value,'$.rv')=renewal_opportunities.version)
         AND EXISTS(SELECT 1 FROM policies p JOIN customers c
           ON c.agency_id=p.agency_id AND c.id=p.customer_id
           WHERE p.agency_id=renewal_opportunities.agency_id
             AND p.id=renewal_opportunities.expiring_policy_id
             AND p.status='ACTIVE' AND p.archived_at IS NULL AND c.archived_at IS NULL)`,
    )
    .bind(target, now, actor.agencyId, json);
}

function taskUpdate(actor: Actor, json: string, target: string, now: string) {
  return actor.db
    .prepare(
      `UPDATE tasks SET assignee_membership_id=?,version=version+1,updated_at=?
       WHERE agency_id=? AND kind='RENEWAL_FOLLOWUP' AND status='OPEN'
         AND EXISTS(SELECT 1 FROM json_each(?) j
           WHERE json_extract(j.value,'$.t')=tasks.id
             AND json_extract(j.value,'$.r')=tasks.renewal_id
             AND json_extract(j.value,'$.tv')=tasks.version
             AND EXISTS(SELECT 1 FROM renewal_opportunities r
               WHERE r.agency_id=tasks.agency_id AND r.id=tasks.renewal_id
                 AND r.version=json_extract(j.value,'$.rv')+1 AND r.assignee_membership_id=?))`,
    )
    .bind(target, now, actor.agencyId, json, target);
}

function receipt(actor: Actor, key: string, fp: string, result: BulkAssignResultDto) {
  return actor.db
    .prepare(
      `INSERT INTO operation_receipts
       (id,agency_id,actor_user_id,actor_membership_id,action,idempotency_key,payload_fingerprint,
        status,response_status,response_body,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,'COMPLETED',200,?,?,?)`,
    )
    .bind(
      crypto.randomUUID(),
      actor.agencyId,
      actor.actorUserId,
      actor.actorMembershipId,
      ACTION,
      key,
      fp,
      JSON.stringify(result),
      result.updatedAt,
      result.updatedAt,
    );
}

function audit(actor: Actor, key: string, fp: string, result: BulkAssignResultDto) {
  const record = buildSafeAuditRecord({
    agencyId: actor.agencyId,
    actorUserId: actor.actorUserId,
    actorMembershipId: actor.actorMembershipId,
    action: AUDIT_ACTION,
    targetType: 'agency_memberships',
    targetId: result.assigneeMembershipId,
    correlationId: crypto.randomUUID(),
    idempotencyKey: key,
    outcome: 'SUCCESS',
    // Kalem listesi değil, sayısı ve özeti tutulur; tek tek takipler makbuzdan doğrulanabilir.
    metadata: {
      afterAssigneeMembershipId: result.assigneeMembershipId,
      itemCount: result.count,
      responseHash: fp,
      changedFields: ['assigneeMembershipId', 'primaryTaskAssigneeMembershipId'],
    },
    createdAt: result.updatedAt,
  });
  return actor.db
    .prepare(
      `INSERT INTO audit_events
       (id,agency_id,actor_user_id,actor_membership_id,action,target_type,target_id,
        correlation_id,idempotency_key,outcome,metadata_json,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      record.id,
      record.agencyId,
      record.actorUserId,
      record.actorMembershipId,
      record.action,
      record.targetType,
      record.targetId,
      record.correlationId,
      record.idempotencyKey,
      record.outcome,
      record.metadataJson,
      record.createdAt,
    );
}

async function findReplay(
  actor: Actor,
  key: string,
  fp: string,
): Promise<BulkAssignResultDto | null> {
  const row = await actor.db
    .prepare(
      `SELECT action,payload_fingerprint,status,response_status,response_body FROM operation_receipts
       WHERE agency_id=? AND actor_user_id=? AND actor_membership_id=? AND idempotency_key=?`,
    )
    .bind(actor.agencyId, actor.actorUserId, actor.actorMembershipId, key)
    .first<{
      action: string;
      payload_fingerprint: string;
      status: string;
      response_status: number | null;
      response_body: string | null;
    }>();
  if (!row) return null;
  if (
    row.action !== ACTION ||
    row.payload_fingerprint !== fp ||
    row.status !== 'COMPLETED' ||
    row.response_status !== 200 ||
    typeof row.response_body !== 'string'
  )
    throw new IdempotencyConflictError('IDEMPOTENCY_CONFLICT');
  return JSON.parse(row.response_body) as BulkAssignResultDto;
}

function mapError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('MEMBERSHIP_PERMISSION_NOT_FOUND')) throw new TaskForbiddenError();
  if (message.includes('BUSINESS_MUTATION_FAILED'))
    throw new TaskConstraintError('ASSIGNEE_NOT_ASSIGNABLE');
  if (message.includes('OPTIMISTIC_CONCURRENCY_CONFLICT')) throw new OptimisticConcurrencyError(0);
  if (message.includes('operation_receipts'))
    throw new IdempotencyConflictError('IDEMPOTENCY_CONCURRENT');
  throw error;
}

export async function bulkAssignRenewalTasks(
  context: AuthenticatedUserContext,
  db: D1Database,
  raw: unknown,
  idempotencyKey: string,
): Promise<{ data: BulkAssignResultDto; replayed: boolean }> {
  const active = context.memberships[0];
  if (!active || active.status !== 'ACTIVE' || active.type !== 'OWNER')
    throw new TaskForbiddenError();
  const key = idempotencyKey.trim();
  if (!key) throw new TaskValidationError('IDEMPOTENCY_KEY_REQUIRED');
  const input = bulkAssignSchema.parse(raw);
  const actor: Actor = {
    db,
    agencyId: active.agencyId,
    actorUserId: context.userId,
    actorMembershipId: active.id,
    actorIdentityId: context.identityId,
    permissionVersion: active.permissionVersion,
  };
  const fp = await computePayloadHash({
    action: ACTION,
    target: input.assigneeMembershipId,
    payload: input,
    version: String(input.items.length),
  });
  const replay = await findReplay(actor, key, fp);
  if (replay) {
    try {
      await db.batch([actorAuthority(actor)]);
    } catch (error) {
      mapError(error);
    }
    return { data: replay, replayed: true };
  }

  const json = JSON.stringify(
    input.items.map((i) => ({
      r: i.renewalId,
      t: i.taskId,
      rv: i.expectedRenewalVersion,
      tv: i.expectedTaskVersion,
    })),
  );
  const count = input.items.length;
  // Var olmayan / başka acenteye ait takip bilgisi sızdırılmaz: hepsi 404.
  const found = await db
    .prepare(`SELECT count(*) n ${itemJoin}`)
    .bind(json, actor.agencyId)
    .first<{ n: number }>();
  if (found?.n !== count) throw new TaskNotFoundError();

  const now = new Date().toISOString();
  const result: BulkAssignResultDto = {
    assigneeMembershipId: input.assigneeMembershipId,
    count,
    updatedAt: now,
    items: input.items.map((i) => ({
      renewalId: i.renewalId,
      taskId: i.taskId,
      renewalVersion: i.expectedRenewalVersion + 1,
      taskVersion: i.expectedTaskVersion + 1,
    })),
  };
  try {
    await db.batch([
      actorAuthority(actor),
      actorHealthAuthority(actor, json, count),
      receipt(actor, key, fp, result),
      targetEligibility(actor, json, count, input.assigneeMembershipId),
      renewalUpdate(actor, json, input.assigneeMembershipId, now),
      cas(db, count, 'OPTIMISTIC_CONCURRENCY_CONFLICT'),
      taskUpdate(actor, json, input.assigneeMembershipId, now),
      cas(db, count, 'OPTIMISTIC_CONCURRENCY_CONFLICT'),
      audit(actor, key, fp, result),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('UNIQUE constraint failed: operation_receipts')) {
      const raced = await findReplay(actor, key, fp);
      if (raced) return { data: raced, replayed: true };
    }
    mapError(error);
  }
  return { data: result, replayed: false };
}
