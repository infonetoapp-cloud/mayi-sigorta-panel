import { Link } from 'react-router';
import { Activity, ArrowRight, CircleAlert, ShieldAlert } from 'lucide-react';
import type { UnifiedTodayTasksResponseData, WorkTaskDto } from '../../shared/types';
import { PageHeader, WorkspaceFeedback } from '../components/layout/PageContainer';
import { Button } from '../components/ui/button';
import { useCustomerResource } from './customers/customer-resource';
import { taskQueueReadSchema } from './today-work/task-queue-read-schema';
import { WorkStatus, workActionHref, workActionLabel } from './today-work/work-presentation';
import { workUrl } from './today-work/work-navigation';
import { FollowupQueueButton } from './today-work/FollowupQueueButton';

const calendarDay = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'full', timeZone: 'UTC' });
type WorkAccess = Pick<
  UnifiedTodayTasksResponseData,
  'canSeeUnassigned' | 'canSeeReassignment' | 'canAssign'
>;

function overviewAction(task: WorkTaskDto, access: WorkAccess) {
  const assignment =
    access.canSeeUnassigned && task.isUnassigned
      ? 'Atanmamış'
      : access.canSeeReassignment && task.needsReassignment
        ? 'Sorumlu değişmeli'
        : undefined;
  if (assignment && access.canAssign && task.kind !== 'GENERAL') {
    return {
      title: task.isUnassigned ? 'Sorumlu ata' : 'Sorumluyu değiştir',
      href: workUrl(task.taskId, 'WORK') + '&work=task',
      assignment,
    };
  }
  return { title: workActionLabel(task), href: workActionHref(task), assignment };
}

function DueTime({ task, timezone }: { task: WorkTaskDto; timezone: string }) {
  const format = new Intl.DateTimeFormat('tr-TR', {
    timeZone: timezone,
    ...(task.bucket !== 'TODAY' ? { dateStyle: 'medium' as const } : {}),
    timeStyle: 'short',
  });
  return <time dateTime={task.dueAt}>{format.format(new Date(task.dueAt))}</time>;
}

function OverviewRows({
  tasks,
  data,
}: {
  tasks: WorkTaskDto[];
  data: UnifiedTodayTasksResponseData;
}) {
  return (
    <ul className="overview-rows" role="list">
      {tasks.map((task) => {
        const action = overviewAction(task, data);
        const policy =
          task.kind === 'RENEWAL_FOLLOWUP'
            ? [task.policyBranchName, task.policyNumber].filter(Boolean).join(' · ')
            : '';
        return (
          <li key={task.taskId}>
            <Link to={action.href} state={{ fromOverview: true }} className="overview-row">
              <span className="overview-row-name">
                <strong>{task.customerDisplayName}</strong>
                <span>{policy ? `${task.title} · ${policy}` : task.title}</span>
                {action.assignment && <span>{action.assignment}</span>}
              </span>
              <span className="overview-row-time">
                <WorkStatus bucket={task.bucket} />
                <DueTime task={task} timezone={data.timezone} />
              </span>
              <span className="overview-row-action">
                {action.title} <ArrowRight aria-hidden="true" size={16} />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default function OverviewPage({ owner }: { owner: boolean }) {
  const { data, error, loading, reload } = useCustomerResource(
    '/api/tasks/today?limit=20' + (owner ? '&unified=true' : ''),
    taskQueueReadSchema,
  );
  // The queue orders each view by due time and limits the result to authorized tasks.
  const renewals = data?.items.filter((task) => task.kind !== 'GENERAL') ?? [];
  const otherTasks = data?.items.filter((task) => task.kind === 'GENERAL') ?? [];
  const counts = !owner
    ? [
        { label: 'Bana atanan takip', value: data?.items.length ?? 0 },
        { label: 'Bana atanan yenileme', value: renewals.length },
      ]
    : [
        {
          label: 'Geciken yenileme takibi',
          value: renewals.filter((task) => task.bucket === 'OVERDUE').length,
          overdue: true,
        },
        {
          label: 'Bugünkü yenileme takibi',
          value: renewals.filter((task) => task.bucket === 'TODAY').length,
        },
        { label: 'Diğer müşteri takipleri', value: otherTasks.length },
      ];

  return (
    <div className="overview-page">
      <PageHeader
        title="Genel Bakış"
        description={
          owner
            ? data && calendarDay.format(new Date(data.todayLocalDate + 'T00:00:00Z'))
            : 'Müşteri ve yenileme takipleriniz'
        }
        action={
          <Button asChild>
            <Link to="/renewals">
              Yenilemelere git <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        }
      />
      {data && !data.hasMore && (
        <dl className="overview-counts" data-scope={owner ? 'team' : 'self'}>
          {counts.map(({ label, value, overdue }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd data-overdue={(overdue && value > 0) || undefined}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="overview-layout">
        {error && (
          <WorkspaceFeedback
            icon={error.status === 403 ? ShieldAlert : CircleAlert}
            title={error.status === 403 ? 'Erişim izni gerekli' : 'Kayıtlar açılamadı'}
            description={
              error.status === 403
                ? 'Takipleri görüntüleme yetkiniz yok.'
                : 'Bağlantınızı kontrol edip yeniden deneyin.'
            }
            nested
            alert
          >
            {error.status >= 500 && (
              <Button onClick={reload}>
                <ArrowRight aria-hidden="true" size={17} /> Yeniden dene
              </Button>
            )}
          </WorkspaceFeedback>
        )}
        {loading && (
          <p className="overview-panel overview-feedback" role="status">
            Takipler yükleniyor…
          </p>
        )}
        {data && (
          <>
            {owner && (
              <section className="overview-panel" aria-labelledby="overview-renewals">
                <h2 id="overview-renewals" className="overview-section-title">
                  Öncelikli yenilemeler
                </h2>
                {renewals.length ? (
                  <OverviewRows tasks={renewals.slice(0, 6)} data={data} />
                ) : (
                  <p className="overview-feedback">Görüntülenecek yenileme takibi yok.</p>
                )}
              </section>
            )}
            <section className="overview-panel" aria-labelledby="overview-other">
              <h2 id="overview-other" className="overview-section-title">
                {owner ? 'Diğer müşteri takipleri' : 'Bana atanan takipler'}
              </h2>
              {(owner ? otherTasks : data.items).length ? (
                <OverviewRows tasks={owner ? otherTasks.slice(0, 6) : data.items} data={data} />
              ) : (
                <p className="overview-feedback">
                  {owner
                    ? 'Görüntülenecek başka müşteri takibi yok.'
                    : 'Size atanmış açık takip yok.'}
                </p>
              )}
            </section>
          </>
        )}
        {error?.status !== 403 && (
          <div className="overview-queue-footer">
            <FollowupQueueButton owner={owner} label="Tüm takipleri aç" />
            {data?.hasMore && <span>Daha fazla takip var.</span>}
          </div>
        )}
      </div>
      {owner && (
        <div className="overview-owner">
          <Button asChild variant="ghost">
            <Link to="/ops/readiness">
              <Activity aria-hidden="true" /> İşletim durumu
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}
