import { ArrowRight, PanelRightOpen, Search } from 'lucide-react';
import { useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { CustomerEditDialog } from '../../components/CustomerEditDialog';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { useTaskQueue } from './use-task-queue';
import { workUrl } from './work-navigation';
import { workActionHref, workActionLabel, WorkStatus } from './work-presentation';

function FollowupQueue({ owner }: { owner: boolean }) {
  const queue = useTaskQueue(owner);
  const location = useLocation();
  const [search, setSearch] = useState('');
  const items = queue.view === 'UNASSIGNED' ? queue.data?.unassignedItems : queue.data?.items;
  const hasMore = queue.view === 'UNASSIGNED' ? queue.data?.unassignedHasMore : queue.data?.hasMore;
  const previousKey: unknown = location.state?.listPositionKey;
  const message: unknown = location.state?.followupQueueMessage;
  const origin = {
    to: location.pathname + location.search,
    positionKey:
      location.state?.followupQueueOpen === true && typeof previousKey === 'string'
        ? previousKey
        : location.key,
  };
  const formatter =
    queue.data &&
    new Intl.DateTimeFormat('tr-TR', {
      timeZone: queue.data.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });

  function searchQueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    queue.search(search);
  }

  return (
    <div className="followup-queue-panel">
      {typeof message === 'string' && <p role="status">{message}</p>}
      <form role="search" aria-label="Takip araması" onSubmit={searchQueue}>
        <Input
          type="search"
          aria-label="Müşteri, poliçe veya iş adı"
          placeholder="Müşteri, poliçe veya iş adı"
          value={search}
          maxLength={80}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" /> Ara
        </Button>
      </form>
      {queue.canSeeUnassigned && (
        <div className="followup-queue-views" role="group" aria-label="Takip kapsamı">
          <Button
            variant="outline"
            aria-pressed={queue.view === 'WORK'}
            onClick={() => queue.change('WORK')}
          >
            Açık takipler
          </Button>
          <Button
            variant="outline"
            aria-pressed={queue.view === 'UNASSIGNED'}
            onClick={() => queue.change('UNASSIGNED')}
          >
            Atanmamış
          </Button>
          {queue.canSeeReassignment && (
            <Button
              variant="outline"
              aria-pressed={queue.view === 'REASSIGNMENT'}
              onClick={() => queue.change('REASSIGNMENT')}
            >
              Sorumlu değişmeli
            </Button>
          )}
        </div>
      )}
      {queue.loading && <p role="status">Takipler yükleniyor…</p>}
      {queue.failure && (
        <div role="alert">
          <p>{queue.failure.message}</p>
          <Button variant="outline" onClick={queue.retry}>
            Yeniden dene
          </Button>
        </div>
      )}
      {!queue.loading && !queue.failure && items?.length === 0 && <p>Açık takip bulunamadı.</p>}
      {!!items?.length && (
        <ul className="overview-rows" role="list">
          {items.map((task) => {
            const assignment = task.isUnassigned
              ? 'Sorumlu ata'
              : task.needsReassignment
                ? 'Sorumluyu değiştir'
                : null;
            const assignRenewal = queue.data?.canAssign && assignment && task.kind !== 'GENERAL';
            return (
              <li key={task.taskId}>
                <Link
                  className="overview-row"
                  to={
                    assignRenewal
                      ? workUrl(task.taskId, 'WORK') + '&work=task'
                      : workActionHref(task)
                  }
                  state={{ followupQueueOrigin: origin, fromOverview: location.pathname === '/' }}
                >
                  <span className="overview-row-name">
                    <strong>{task.customerDisplayName}</strong>
                    <span>
                      {task.title}
                      {task.kind !== 'GENERAL' && task.policyBranchName
                        ? ' · ' + task.policyBranchName
                        : ''}
                    </span>
                  </span>
                  <span className="overview-row-time">
                    <WorkStatus bucket={task.bucket} />
                    <time dateTime={task.dueAt}>{formatter?.format(new Date(task.dueAt))}</time>
                  </span>
                  <span className="overview-row-action">
                    {assignRenewal ? assignment : workActionLabel(task)}{' '}
                    <ArrowRight aria-hidden="true" size={16} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && !queue.failure && (
        <Button variant="outline" disabled={!!queue.loading} onClick={queue.more}>
          Daha fazla takip yükle
        </Button>
      )}
    </div>
  );
}

export function FollowupQueueButton({
  owner,
  label = 'Takip kuyruğu',
  onOpen,
}: {
  owner: boolean;
  label?: string;
  onOpen?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const opener = useRef<HTMLButtonElement>(null);
  const [openedLocation, setOpenedLocation] = useState<string>();
  const open = openedLocation === location.key || location.state?.followupQueueOpen === true;
  return (
    <>
      <Button
        ref={opener}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-list-return-target="followup-queue"
        onClick={(event) => {
          onOpen?.(event);
          setOpenedLocation(location.key);
        }}
      >
        <PanelRightOpen aria-hidden="true" /> {label}
      </Button>
      {open && (
        <CustomerEditDialog
          title="Takip kuyruğu"
          closeLabel="Takip kuyruğunu kapat"
          onDismiss={() => {
            setOpenedLocation(undefined);
            if (location.state?.followupQueueOpen === true) {
              void navigate(location.pathname + location.search, {
                replace: true,
                state: {
                  ...location.state,
                  followupQueueOpen: false,
                  followupQueueMessage: undefined,
                },
              });
            }
            requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
          }}
        >
          <FollowupQueue owner={owner} />
        </CustomerEditDialog>
      )}
    </>
  );
}
