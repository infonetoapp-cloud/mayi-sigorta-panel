export const standaloneCompletionAuditAction = 'renewal.task.completed';
export const taskCancellationAuditAction = 'renewal.task.cancelled';
export const generalTaskCancellationAuditAction = 'task.general.cancel';
export const laterPlanAuditAction = 'renewal.task.planned';

type TaskAlias = 't' | 'planned' | 'source' | 'last_task';

function closedWithAudit(task: TaskAlias, eventFilter: string) {
  return `(${task}.status='COMPLETED'
    AND EXISTS(SELECT 1 FROM audit_events completed
      WHERE completed.agency_id=${task}.agency_id AND completed.target_type='tasks'
        AND completed.target_id=${task}.id AND ${eventFilter}
        AND completed.outcome='SUCCESS' AND completed.created_at=${task}.completed_at
        AND completed.actor_membership_id=${task}.completed_by_membership_id
        AND json_extract(completed.metadata_json,'$.targetVersion')=${task}.version))`;
}

export function renewalTaskCancelled(task: 't' | 'planned') {
  return closedWithAudit(task, `completed.action='${taskCancellationAuditAction}'`);
}

export function generalTaskCancelled(task: 't' | 'last_task') {
  return closedWithAudit(task, `completed.action='${generalTaskCancellationAuditAction}'`);
}

export function workTaskCancelled(task: 't') {
  return closedWithAudit(
    task,
    `completed.action IN ('${taskCancellationAuditAction}','${generalTaskCancellationAuditAction}')`,
  );
}

function latestClosedWithoutOpenTask(task: TaskAlias) {
  return `NOT EXISTS(SELECT 1 FROM tasks open
      WHERE open.agency_id=${task}.agency_id AND open.renewal_id=${task}.renewal_id
        AND open.kind='RENEWAL_FOLLOWUP' AND open.status='OPEN')
    AND ${task}.id=(SELECT latest.id FROM tasks latest
      WHERE latest.agency_id=${task}.agency_id AND latest.renewal_id=${task}.renewal_id
        AND latest.kind='RENEWAL_FOLLOWUP'
      ORDER BY latest.completed_at DESC,latest.created_at DESC,latest.id DESC LIMIT 1)`;
}

export function renewalPlanSource(task: 't' | 'source') {
  return `(${closedWithAudit(task, `completed.action IN ('${standaloneCompletionAuditAction}','${taskCancellationAuditAction}')`)}
    AND ${latestClosedWithoutOpenTask(task)})`;
}

export function renewalTaskRestorable(task: 't' | 'planned') {
  return `(${renewalTaskCancelled(task)} AND ${latestClosedWithoutOpenTask(task)})`;
}

export function renewalPlanMemberGrants(membership: 'm.id' | '?') {
  return `(EXISTS(SELECT 1 FROM membership_permissions g WHERE g.membership_id=${membership}
      AND g.permission_code='task.update' AND g.scope IN ('AGENCY','ASSIGNED'))
    AND EXISTS(SELECT 1 FROM membership_permissions g WHERE g.membership_id=${membership}
      AND g.permission_code='task.create' AND g.scope='UNSCOPED'))`;
}
