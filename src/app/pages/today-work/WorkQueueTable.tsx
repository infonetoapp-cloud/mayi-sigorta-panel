import type { KeyboardEvent, MouseEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { ArrowRight } from 'lucide-react';
import type { TaskDueBucket, TodayTaskDto, WorkTaskDto } from '../../../shared/types';
import { WorkStatus, workActionHref, workActionLabel, workStatuses } from './work-presentation';

export const workQueueBuckets = Object.keys(workStatuses) as TaskDueBucket[];

export function WorkQueueTable({
  items,
  returnedId,
  timezone,
  onSelect,
  onKeyDown,
  register,
  onNavigate,
}: {
  items: readonly WorkTaskDto[];
  returnedId?: string;
  timezone: string;
  onSelect: (task: TodayTaskDto) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, task: WorkTaskDto) => void;
  register: (id: string, node: HTMLElement | null) => void;
  onNavigate?: (task: WorkTaskDto) => void;
}) {
  const route = useLocation();
  if (!items.length) return null;
  const date = new Intl.DateTimeFormat('tr-TR', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  function remember(event: MouseEvent<HTMLAnchorElement>, task: WorkTaskDto) {
    if (
      event.button ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    onNavigate?.(task);
  }
  return (
    <div className="work-queue-groups">
      {workQueueBuckets.map((bucket) => {
        const rows = items.filter((item) => item.bucket === bucket);
        if (!rows.length) return null;
        const { heading } = workStatuses[bucket];
        return (
          <section key={bucket} className="work-group" data-bucket={bucket} aria-label={heading}>
            <h3>
              {heading}{' '}
              <span className="work-group-count" aria-label={`${rows.length} yüklü takip`}>
                {rows.length}
              </span>
            </h3>
            <table className="work-queue-table" role="table">
              <caption className="sr-only">{heading} — yüklenen kayıtlar</caption>
              <colgroup>
                {[26, 30, 23, 21].map((width) => (
                  <col key={width} style={{ width: `${width}%` }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Müşteri</th>
                  <th scope="col">Yapılacak iş</th>
                  <th scope="col">Takip zamanı</th>
                  <th scope="col">Sıradaki eylem</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {rows.map((task) => {
                  const branch = task.kind === 'GENERAL' ? task.branchName : task.policyBranchName;
                  const policy =
                    task.kind === 'GENERAL'
                      ? null
                      : [task.policyVehicleLabel, task.policyNumber].filter(Boolean).join(' · ');
                  const action = workActionLabel(task);
                  return (
                    <tr
                      key={task.taskId}
                      role="row"
                      data-returned={task.taskId === returnedId || undefined}
                    >
                      <th scope="row" role="rowheader" className="work-row-customer">
                        <Link
                          className="work-customer-link"
                          to={`/customers/${encodeURIComponent(task.customerId)}`}
                          state={{ workReturn: route.key }}
                          ref={(node) => register(task.taskId, node)}
                          onKeyDown={(event) => onKeyDown(event, task)}
                          onClick={(event) => remember(event, task)}
                        >
                          {task.customerDisplayName}
                        </Link>
                      </th>
                      <td role="cell" className="work-row-topic">
                        <strong>{task.title}</strong>
                        {(branch || policy) && (
                          <span>{[branch, policy].filter(Boolean).join(' · ')}</span>
                        )}
                      </td>
                      <td role="cell" className="work-row-due">
                        <WorkStatus bucket={bucket} />
                        <time dateTime={task.dueAt}>{date.format(new Date(task.dueAt))}</time>
                      </td>
                      <td role="cell" className="work-row-next">
                        {task.kind === 'GENERAL' ? (
                          <Link
                            className="work-row-action"
                            to={workActionHref(task)}
                            state={{ workReturn: route.key }}
                            onClick={(event) => remember(event, task)}
                          >
                            {action} <ArrowRight size={16} aria-hidden="true" />
                          </Link>
                        ) : (
                          <button
                            className="work-row-action"
                            type="button"
                            onClick={() => onSelect(task)}
                          >
                            {action}
                            <span className="sr-only">
                              {' '}
                              — {task.customerDisplayName} {task.title}
                            </span>
                            <ArrowRight size={16} aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
