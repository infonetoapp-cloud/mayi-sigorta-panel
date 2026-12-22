import { useMemo } from 'react';
import { Link, Navigate } from 'react-router';
import { useCustomerResource } from '../customers/customer-resource';
import { taskQueueContextFor } from './task-queue-read-schema';

// Resolve only the bookmarked row under its existing permissions. Never list colleagues' reminders.
export default function LegacyTaskLink({
  taskId,
  queue,
  section,
}: {
  taskId: string;
  queue: string | null;
  section: string | null;
}) {
  const mode = queue === 'UNASSIGNED' || queue === 'REASSIGNMENT' ? queue : 'WORK';
  const unassigned = mode === 'UNASSIGNED';
  const schema = useMemo(() => taskQueueContextFor(taskId, unassigned), [taskId, unassigned]);
  const { data, error, reload } = useCustomerResource(
    '/api/tasks/' + encodeURIComponent(taskId) + '/context?queue=' + mode,
    schema,
  );
  if (error)
    return (
      <div>
        <p role="alert">Bu eski bağlantı açılamadı. Kaydı Yenilemeler’de arayabilirsiniz.</p>
        <Link to="/renewals">Yenilemelere dön</Link>{' '}
        <button type="button" onClick={reload}>
          Tekrar dene
        </button>
      </div>
    );
  const row = (unassigned ? data?.unassignedItems : data?.items)?.find(
    (item) => item.taskId === taskId,
  );
  if (!row) return <p role="status">Kayıt açılıyor…</p>;
  if (row.kind === 'GENERAL')
    return (
      <Navigate
        replace
        to={
          row.caseId
            ? '/sales-cases/' + encodeURIComponent(row.caseId)
            : '/tasks/' + encodeURIComponent(taskId)
        }
      />
    );
  const destination =
    section === 'renew' || section === 'lost' || section === 'note' ? section : 'communication';
  return (
    <Navigate
      replace
      to={'/renewals/' + encodeURIComponent(row.renewalId) + '?section=' + destination}
    />
  );
}
