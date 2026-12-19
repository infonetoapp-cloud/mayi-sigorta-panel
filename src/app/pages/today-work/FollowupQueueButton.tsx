import { ArrowRight, PanelRightOpen, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { CustomerEditDialog } from '../../components/CustomerEditDialog';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { BulkAssignBar } from './BulkAssignBar';
import { useTaskQueue } from './use-task-queue';
import { useWorkNavigation, workUrl } from './work-navigation';
import { workActionHref, workActionLabel, workStatuses, WorkStatus } from './work-presentation';

function FollowupQueue({ owner }: { owner: boolean }) {
  const location = useLocation();
  const positions = useWorkNavigation()?.followupPanels;
  const restoreKey: unknown = location.state?.followupQueueRestoreKey;
  const [bookmark] = useState(() =>
    positions?.get(typeof restoreKey === 'string' ? restoreKey : location.key),
  );
  const queue = useTaskQueue(
    owner,
    bookmark && {
      queue: bookmark.queue,
      pageUrls: bookmark.pageUrls,
      appliedSearch: bookmark.appliedSearch,
    },
  );
  const [search, setSearch] = useState(bookmark?.queueSearch ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const items = queue.view === 'UNASSIGNED' ? queue.data?.unassignedItems : queue.data?.items;
  const hasMore = queue.view === 'UNASSIGNED' ? queue.data?.unassignedHasMore : queue.data?.hasMore;
  // Toplu atama yalnız sahip için ve atama gerektiren görünümlerde; genel işler kapsam dışı.
  const bulk =
    !!queue.data?.canAssign && (queue.view === 'UNASSIGNED' || queue.view === 'REASSIGNMENT');
  const assignable = useMemo(
    () => (bulk ? (items ?? []).filter((task) => task.kind !== 'GENERAL') : []),
    [bulk, items],
  );
  const selected = assignable.filter((task) => picked.has(task.taskId));
  useEffect(() => setPicked(new Set()), [queue.view, queue.searchTerm]);
  const previousKey: unknown = location.state?.listPositionKey;
  const message: unknown = location.state?.followupQueueMessage;
  const origin = {
    to: location.pathname + location.search,
    positionKey: typeof previousKey === 'string' ? previousKey : location.key,
    panelKey: location.key,
  };
  const formatter =
    queue.data &&
    new Intl.DateTimeFormat('tr-TR', {
      timeZone: queue.data.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });

  useEffect(() => {
    if (!bookmark || restored.current || !queue.data || queue.loading || queue.failure) return;
    const frame = requestAnimationFrame(() => {
      const container = panel.current?.closest('.customer-edit-dialog-content');
      if (container) container.scrollTop = bookmark.scrollTop;
      const row = [
        ...(panel.current?.querySelectorAll<HTMLAnchorElement>('[data-followup-task]') ?? []),
      ].find((link) => link.dataset.followupTask === bookmark.taskId);
      if (!row) return;
      restored.current = true;
      row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [bookmark, queue.data, queue.failure, queue.loading]);

  function rememberRow(event: MouseEvent<HTMLAnchorElement>, taskId: string) {
    if (
      !positions ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    positions.set(location.key, {
      taskId,
      queue: queue.view,
      pageUrls: queue.pageUrls(),
      scrollTop: panel.current?.closest('.customer-edit-dialog-content')?.scrollTop ?? 0,
      queueSearch: search,
      appliedSearch: queue.searchTerm,
    });
    if (positions.size > 10) positions.delete(positions.keys().next().value!);
  }

  useEffect(() => {
    if (search.trim() === queue.searchTerm || search.trim().length === 1) return;
    const timer = setTimeout(() => queue.search(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [queue.searchTerm, search, queue.search]);
  function searchQueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    queue.search(search);
  }

  return (
    <div className="followup-queue-panel" ref={panel}>
      {typeof message === 'string' && <p role="status">{message}</p>}
      {bulkMessage && <p role="status">{bulkMessage}</p>}
      <form role="search" aria-label="Takip araması" onSubmit={searchQueue}>
        <Input
          type="search"
          aria-label="Müşteri, plaka, poliçe veya iş adı"
          placeholder="Ad, telefon, plaka veya poliçe no"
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
      {bulk && assignable.length > 0 && (
        <BulkAssignBar
          selected={selected}
          loaded={assignable.length}
          onSelectAll={(all) =>
            setPicked(all ? new Set(assignable.map((task) => task.taskId)) : new Set())
          }
          onClear={() => setPicked(new Set())}
          onDone={(text) => {
            setPicked(new Set());
            setBulkMessage(text);
            queue.refresh();
          }}
        />
      )}
      {!!items?.length && (
        <ul aria-label="Görev tarihine göre takipler" className="followup-queue-rows" role="list">
          {items.map((task) => {
            const topic =
              task.kind === 'GENERAL'
                ? task.title
                : [task.title, task.policyVehicleLabel, task.policyBranchName, task.policyNumber]
                    .filter(Boolean)
                    .join(' · ');
            const assignment = task.isUnassigned
              ? 'Sorumlu ata'
              : task.needsReassignment
                ? 'Sorumluyu değiştir'
                : null;
            const assignRenewal = queue.data?.canAssign && assignment && task.kind !== 'GENERAL';
            return (
              <li
                key={task.taskId}
                className={
                  bulk && task.kind !== 'GENERAL' ? 'followup-queue-selectable' : undefined
                }
              >
                {bulk && task.kind !== 'GENERAL' && (
                  <input
                    type="checkbox"
                    aria-label={`${task.customerDisplayName} takibini seç`}
                    checked={picked.has(task.taskId)}
                    onChange={(event) => {
                      const next = new Set(picked);
                      if (event.target.checked) next.add(task.taskId);
                      else next.delete(task.taskId);
                      setPicked(next);
                    }}
                  />
                )}
                <Link
                  className="followup-queue-row"
                  data-followup-task={task.taskId}
                  to={
                    assignRenewal
                      ? workUrl(task.taskId, 'WORK') + '&work=task'
                      : workActionHref(task)
                  }
                  state={{ followupQueueOrigin: origin }}
                  aria-label={[
                    (assignRenewal ? assignment : workActionLabel(task)) +
                      ': ' +
                      task.customerDisplayName,
                    topic,
                    workStatuses[task.bucket].label,
                    formatter?.format(new Date(task.dueAt)),
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  onClick={(event) => rememberRow(event, task.taskId)}
                >
                  <span className="followup-queue-row-name">
                    <strong>{task.customerDisplayName}</strong>
                    <span>{topic}</span>
                  </span>
                  <span className="followup-queue-row-time">
                    <WorkStatus bucket={task.bucket} />
                    <time dateTime={task.dueAt}>{formatter?.format(new Date(task.dueAt))}</time>
                  </span>
                  <span className="followup-queue-row-action">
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
  onOpen,
}: {
  owner: boolean;
  onOpen?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const opener = useRef<HTMLButtonElement>(null);
  const open = location.state?.followupQueueOpen === true;
  return (
    <>
      <Button
        ref={opener}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Takip listesi"
        data-list-return-target="followup-queue"
        onClick={(event) => {
          onOpen?.(event);
          void navigate(location.pathname + location.search, {
            replace: true,
            state: {
              ...location.state,
              listPositionKey: location.key,
              followupQueueOpen: true,
              followupQueueRestoreKey: undefined,
            },
          });
        }}
      >
        <PanelRightOpen aria-hidden="true" />{' '}
        <span>
          Takip<span className="followup-label-end"> listesi</span>
        </span>
      </Button>
      {open && (
        <CustomerEditDialog
          title="Takip listesi"

          closeLabel="Takip listesini kapat"
          onDismiss={() => {
            void navigate(location.pathname + location.search, {
              replace: true,
              state: {
                ...location.state,
                followupQueueOpen: false,
                followupQueueRestoreKey: undefined,
                followupQueueMessage: undefined,
              },
            });
            requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
          }}
        >
          <FollowupQueue owner={owner} />
        </CustomerEditDialog>
      )}
    </>
  );
}
