import {
  createRenewalReadAuthorization,
  type RenewalReadAuthorization,
} from '../auth/authorization';
import type { AuthenticatedUserContext } from '../auth/identity';
import type { RenewalBrowseDetail } from '../../shared/renewal-browsing';
import type { TodayTaskDto } from '../../shared/types';
import { readCustomerCoverage } from '../customers/coverage';
import { TaskForbiddenError, TaskNotFoundError } from '../tasks/errors';
import { listTodayTasks } from '../tasks/service';
import { readRenewal } from './browsing';
import { activeMembership } from './commands';
import { listRenewalInteractions } from './engagement';

export async function readRenewalTaskContext(
  context: AuthenticatedUserContext,
  db: D1Database,
  renewal: RenewalBrowseDetail,
  planOnly = false,
  renewalRead?: RenewalReadAuthorization,
) {
  if (!renewal.isOpen || renewal.parentArchived || renewal.policy.status !== 'ACTIVE') return null;
  const { agencyId } = activeMembership(context);
  const selection = planOnly
    ? "AND status='COMPLETED' ORDER BY completed_at DESC,created_at DESC,id DESC LIMIT 1"
    : "AND status='OPEN' LIMIT 2";
  const candidates = await db
    .prepare(
      `SELECT id FROM tasks WHERE agency_id=? AND renewal_id=? AND customer_id=? AND kind='RENEWAL_FOLLOWUP' ${selection}`,
    )
    .bind(agencyId, renewal.id, renewal.customer.id)
    .all<{ id: string }>();
  if (!candidates.success) throw new Error('Follow-up selection failed.');
  if (!candidates.results.length) return null;
  if (candidates.results.length !== 1) throw new TaskNotFoundError();
  const { id } = candidates.results[0]!;
  const page = await listTodayTasks(
    context,
    db,
    { limit: 1, unified: 'true', planOnly },
    id,
    renewalRead,
  );
  const current = page.items.find(
    (row): row is TodayTaskDto =>
      row.kind !== 'GENERAL' && row.taskId === id && row.renewalId === renewal.id,
  );
  if (!current && !planOnly) throw new TaskNotFoundError();
  return current ?? null;
}

export async function readRenewalConversation(
  context: AuthenticatedUserContext,
  db: D1Database,
  id: string,
) {
  const renewalRead = createRenewalReadAuthorization(db, context);
  const renewal = await readRenewal(context, db, id, renewalRead);
  const [coverage, followup, history] = await Promise.allSettled([
    readCustomerCoverage(db, context, [renewal.customer.id], true, renewalRead),
    readRenewalTaskContext(context, db, renewal, false, renewalRead),
    renewal.parentArchived || renewal.policy.status !== 'ACTIVE'
      ? null
      : listRenewalInteractions(context, db, id, renewalRead),
  ]);
  const branches = coverage.status === 'fulfilled' && coverage.value.get(renewal.customer.id);
  const task = followup.status === 'fulfilled' ? followup.value : null;
  return {
    renewal,
    branches: branches ? { available: branches.available, types: branches.types } : null,
    // An out-of-scope private task and an absent task have the same public representation.
    followup: task
      ? {
          renewalId: task.renewalId,
          taskId: task.taskId,
          taskVersion: task.taskVersion,
          renewalVersion: task.renewalVersion,
          dueAt: task.dueAt,
          needsReassignment: task.needsReassignment,
          primaryContact: task.primaryContact,
        }
      : null,
    followupUnavailable:
      followup.status === 'rejected' &&
      !(
        followup.reason instanceof TaskForbiddenError ||
        followup.reason instanceof TaskNotFoundError
      ),
    history: history.status === 'fulfilled' ? history.value : null,
  };
}
