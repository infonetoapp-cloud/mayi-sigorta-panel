import {
  ArrowRight,
  CalendarDays,
  Check,
  FileText,
  MessagesSquare,
  NotebookPen,
  Pencil,
  Receipt,
  RotateCcw,
  ScrollText,
  X,
} from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  customerHistoryPage,
  type CustomerHistoryEntry,
  type CustomerHistoryPlanSource,
} from '../../../shared/customer-history';
import type { TodayTaskDto } from '../../../shared/types';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { RecordStatus, type RecordTone } from '../../components/ui/record-status';
import { formatMoneyMinor } from '../../lib/monetary';
import { storedPolicyDate } from '../policies/policy-display';
import { interactionOutcomes } from '../today-work/interaction-model';
import { workUrl } from '../today-work/work-navigation';
import { TaskOperationsSection, type TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { readCustomerResource, useCustomerResource } from './customer-resource';
import { CustomerNumberGuard } from './CustomerNumberGuard';
import { LoadingSkeleton } from '../../components/ui/loading-skeleton';

const date = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const labels = {
  NOTE: { text: 'Müşteri notu', icon: NotebookPen },
  INTERACTION: { text: 'Görüşme kaydı', icon: MessagesSquare },
  PRICE: { text: 'Teklif tutarı', icon: Receipt },
  QUOTE: { text: 'Teklif tutarı', icon: Receipt },
  POLICY: { text: 'Poliçe primi', icon: FileText },
  AMENDMENT: { text: 'Zeyil', icon: ScrollText },
} as const;
function target(item: CustomerHistoryEntry) {
  if (item.kind === 'PRICE') return `/sales-cases/${encodeURIComponent(item.caseId)}`;
  if (item.kind === 'QUOTE') return `/renewals/${encodeURIComponent(item.renewalId)}`;
  if (item.kind === 'POLICY' || item.kind === 'AMENDMENT')
    return `/policies/${encodeURIComponent(item.policyId)}${item.kind === 'AMENDMENT' ? '?section=amendments' : ''}`;
}
function entryTitle(item: CustomerHistoryEntry) {
  if (item.kind === 'INTERACTION') return interactionOutcomes[item.outcome];
  if (item.kind === 'POLICY') return item.policyNumber + ' · ' + item.label;
  if (item.kind === 'AMENDMENT') return item.label + ' · Poliçe ' + item.policyNumber;
  return item.label;
}
type Interaction = Extract<CustomerHistoryEntry, { kind: 'INTERACTION' }>;
type Followup = Pick<
  NonNullable<Interaction['followup']>,
  'dueAt' | 'taskId' | 'status' | 'edit' | 'restore'
>;
type EditMode = 'plan' | 'reschedule' | 'cancel' | 'restore';
const interactionTones = {
  CONTACT_CONFIRMED: 'success',
  ATTEMPT_NO_RESPONSE: 'waiting',
  WHATSAPP_OPENED: 'info',
  NOTE: 'neutral',
} satisfies Record<Interaction['outcome'], RecordTone>;
const clean = { dirty: false, unresolved: false };

export function CustomerHistory({
  customerId,
  archived,
  positionReady,
  composing,
  onFollowupPlanned,
}: {
  customerId: string;
  archived: boolean;
  positionReady: boolean;
  composing: boolean;
  onFollowupPlanned?: () => void;
}) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const cursor = params.get('historyAfter');
  const suffix = cursor ? '?' + new URLSearchParams({ cursor }) : '';
  const { data, error, loading, reload, prepareUpdate } = useCustomerResource(
    `/api/customers/${encodeURIComponent(customerId)}/history${suffix}`,
    customerHistoryPage,
  );
  const [editor, setEditor] = useState<{
    entryId: string;
    source: CustomerHistoryPlanSource;
    mode: EditMode;
  } | null>(null);
  const [planRisk, setPlanRisk] = useState<TaskOperationRisk>(clean);
  const [feedback, setFeedback] = useState<{ entryId: string; message: string }>();
  const focusRequest = useRef<{
    key: string;
    target: 'planSource' | 'cancelSource' | 'restoreSource' | 'listReturnTarget';
  }>(null);
  useEffect(() => {
    if (composing) {
      setEditor(null);
      setPlanRisk(clean);
    }
  }, [composing]);
  const { tableRegion, listUrl, listPositionKey, rememberPosition } = useListReturn(
    !!data && positionReady,
    undefined,
    typeof location.state?.customerHistoryEntry === 'string'
      ? location.state.customerHistoryEntry
      : undefined,
  );
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const candidates = tableRegion.current?.querySelectorAll<HTMLElement>(
      request.target === 'planSource'
        ? 'button[data-plan-source]'
        : request.target === 'cancelSource'
          ? 'button[data-cancel-source]'
          : request.target === 'restoreSource'
            ? 'button[data-restore-source]'
            : '[data-list-return-target]',
    );
    const target = Array.from(candidates ?? []).find(
      (element) => element.dataset[request.target] === request.key,
    );
    if (target) {
      target.focus();
      focusRequest.current = null;
    }
  }, [data, editor, tableRegion]);
  const returnState = {
    customerHistoryUrl: listUrl,
    listPositionKey,
    customerProfileListPositionKey:
      location.state?.customerProfileListPositionKey ?? location.state?.listPositionKey,
    workReturn: location.state?.workReturn,
  };
  function page(after: string | null) {
    const next = new URLSearchParams(params);
    if (after) next.set('historyAfter', after);
    else next.delete('historyAfter');
    setParams(next, { state: { ...location.state, customerHistoryEntry: undefined } });
  }
  function openEditor(entryId: string, source: CustomerHistoryPlanSource, mode: EditMode) {
    setFeedback(undefined);
    setEditor({ entryId, source, mode });
    setPlanRisk({ dirty: true, unresolved: false });
  }
  function followupLine(
    followup: Followup,
    key: string,
    entryId: string,
    title: string,
    latest: boolean,
  ) {
    const completed = followup.status === 'COMPLETED';
    const cancelled = followup.status === 'CANCELLED';
    const closed = completed || cancelled;
    const editable = followup.edit;
    const restorable = followup.restore;
    return (
      <div className="customer-history-followup" data-state={followup.status}>
        <div className="customer-history-followup-fact">
          <CalendarDays size={16} aria-hidden="true" />
          <div className="customer-history-followup-time">
            <small>{title}</small>
            <time dateTime={followup.dueAt}>{date.format(new Date(followup.dueAt))}</time>
          </div>
        </div>
        <div className="customer-history-followup-actions">
          <RecordStatus
            tone={cancelled ? 'danger' : completed ? 'success' : 'info'}
            tabIndex={closed && latest ? -1 : undefined}
            data-list-return-target={closed && latest ? key : undefined}
          >
            {completed && <Check size={13} aria-hidden="true" />}
            {cancelled && <X size={13} aria-hidden="true" />}
            {cancelled ? 'İptal edildi' : completed ? 'Tamamlandı' : 'Planlandı'}
          </RecordStatus>
          {followup.taskId && (
            <Button asChild variant="outline" size="sm">
              <Link
                to={workUrl(followup.taskId, 'WORK') + '&work=task'}
                state={{ ...returnState, customerHistoryEntry: key }}
                data-list-return-target={latest ? key : undefined}
                onClick={rememberPosition}
              >
                Takibi aç
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          )}
          {editable && latest && !archived && !composing && editor?.entryId !== entryId && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!editor}
                data-plan-source={key}
                onClick={() => openEditor(entryId, editable, 'reschedule')}
              >
                <Pencil aria-hidden="true" />
                Tarihi değiştir
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="customer-history-cancel"
                data-cancel-source={key}
                disabled={!!editor}
                onClick={() => openEditor(entryId, editable, 'cancel')}
              >
                Takibi iptal et
              </Button>
            </>
          )}
          {restorable && latest && !archived && !composing && editor?.entryId !== entryId && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-restore-source={key}
              disabled={!!editor}
              onClick={() => openEditor(entryId, restorable, 'restore')}
            >
              <RotateCcw aria-hidden="true" />
              İptali geri al
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <section className="customer-history" aria-labelledby="customer-history-title">
      <CustomerNumberGuard
        protectSearch
        label="Takip planı"
        dirty={planRisk.dirty}
        unresolved={planRisk.unresolved}
      />
      <div className="customer-history-heading">
        <h2 id="customer-history-title">Müşteri geçmişi</h2>
      </div>
      {loading && <LoadingSkeleton label="Geçmiş yükleniyor…" lines={3} />}
      {error && (
        <div role="alert">
          <p>Geçmiş görüntülenemedi.</p>
          {cursor ? (
            <Button variant="outline" onClick={() => page(null)}>
              En yeni kayıtlara dön
            </Button>
          ) : (
            error.status >= 500 && (
              <Button variant="outline" onClick={reload}>
                Yeniden dene
              </Button>
            )
          )}
        </div>
      )}
      {data?.items.length === 0 && <p>Görüntülenebilir geçmiş kaydı yok.</p>}
      {!!data?.items.length && (
        <div ref={tableRegion}>
          <ol className="customer-history-items" role="list" aria-label="Müşteri geçmişi kayıtları">
            {data.items.map((item) => {
              const badge = labels[item.kind];
              const Icon = badge.icon;
              const title = entryTitle(item);
              const href = target(item);
              const key = item.kind + ':' + item.id;
              const planFrom = item.kind === 'INTERACTION' && item.followup?.planFrom;
              const openPlan =
                editor?.entryId === item.id && item.kind === 'INTERACTION' ? editor : null;
              const amount =
                'amountMinor' in item && item.amountMinor !== null && item.currency
                  ? formatMoneyMinor(item.amountMinor, item.currency)
                  : null;
              return (
                <li key={key} data-kind={item.kind}>
                  <Icon className="customer-history-icon" size={18} aria-hidden="true" />
                  <div className="customer-history-copy">
                    <div className="customer-history-meta">
                      <RecordStatus tone={item.kind === 'INTERACTION' ? 'info' : 'neutral'}>
                        {badge.text}
                      </RecordStatus>
                      <time dateTime={item.occurredAt}>
                        {date.format(new Date(item.occurredAt))}
                      </time>
                    </div>
                    <div className="customer-history-value">
                      {href ? (
                        <Link
                          to={href}
                          className="customer-history-link"
                          state={returnState}
                          data-list-return-target={key}
                          onClick={rememberPosition}
                        >
                          {title}
                        </Link>
                      ) : item.kind === 'INTERACTION' ? (
                        <strong
                          className="customer-history-outcome"
                          data-tone={interactionTones[item.outcome]}
                        >
                          {title}
                        </strong>
                      ) : title ? (
                        <strong>{title}</strong>
                      ) : null}
                      {amount && <strong>{amount}</strong>}
                    </div>
                    {item.kind === 'INTERACTION' && item.contactName && (
                      <div className="customer-history-contact">
                        <small>İrtibat</small>
                        <strong>{item.contactName}</strong>
                      </div>
                    )}
                    {item.kind === 'AMENDMENT' && (
                      <small>
                        Geçerlilik {storedPolicyDate(item.effectiveDate)}
                        {amount && ' · Prim farkı'}
                      </small>
                    )}
                    {item.kind === 'POLICY' && (item.archived || item.status !== 'ACTIVE') && (
                      <small>
                        {[
                          item.archived && 'İşleme kapalı',
                          item.status === 'CANCELLED' && 'İptal',
                          item.status === 'VOIDED' && 'Geçersiz',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                    {'content' in item && item.content && <p>{item.content}</p>}
                    {item.kind === 'INTERACTION' && item.followup && (
                      <>
                        {followupLine(
                          item.followup,
                          key,
                          item.id,
                          'Sonraki takip',
                          !item.followup.planned,
                        )}
                        {item.followup.planned &&
                          followupLine(item.followup.planned, key, item.id, 'Yeni takip', true)}
                        {feedback?.entryId === item.id && (
                          <p role="status" className="customer-history-plan-notice">
                            {feedback.message}
                          </p>
                        )}
                        {planFrom && !archived && !composing && !openPlan && (
                          <div className="customer-history-plan-action">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!!editor}
                              data-plan-source={key}
                              onClick={() => openEditor(item.id, planFrom, 'plan')}
                            >
                              Yeni takip planla
                            </Button>
                          </div>
                        )}
                        {openPlan && (
                          <div className="customer-history-plan">
                            <TaskOperationsSection
                              followupOnly
                              planOnly={openPlan.mode === 'plan'}
                              historyAction={openPlan.mode === 'plan' ? undefined : openPlan.mode}
                              task={openPlan.source}
                              canOperate={() => !archived && !composing}
                              onRisk={setPlanRisk}
                              onDismissPlan={() => {
                                focusRequest.current = {
                                  key,
                                  target:
                                    openPlan.mode === 'cancel'
                                      ? 'cancelSource'
                                      : openPlan.mode === 'restore'
                                        ? 'restoreSource'
                                        : 'planSource',
                                };
                                setEditor(null);
                                setPlanRisk(clean);
                              }}
                              read={async (signal, savedTaskId) => {
                                const url =
                                  '/api/renewals/' +
                                  encodeURIComponent(openPlan.source.renewalId) +
                                  '/operation-context';
                                if (!savedTaskId) {
                                  const current = await readCustomerResource<TodayTaskDto | null>(
                                    openPlan.mode === 'plan' || openPlan.mode === 'restore'
                                      ? url + '?plan=true'
                                      : url,
                                    signal,
                                  );
                                  return {
                                    current:
                                      current?.taskId === openPlan.source.taskId
                                        ? current
                                        : undefined,
                                    apply() {},
                                  };
                                }
                                const [current, snapshot] = await Promise.all([
                                  openPlan.mode === 'cancel'
                                    ? null
                                    : readCustomerResource<TodayTaskDto | null>(url, signal),
                                  prepareUpdate(signal),
                                ]);
                                const row = snapshot.data.items.find(
                                  (entry) => entry.kind === 'INTERACTION' && entry.id === item.id,
                                );
                                const followup = row?.kind === 'INTERACTION' ? row.followup : null;
                                const apply = () => {
                                  snapshot.apply();
                                  onFollowupPlanned?.();
                                };
                                if (openPlan.mode === 'cancel') {
                                  const cancelledTaskId =
                                    followup?.planned?.cancelledTaskId === savedTaskId ||
                                    followup?.cancelledTaskId === savedTaskId
                                      ? savedTaskId
                                      : undefined;
                                  return { current: undefined, cancelledTaskId, apply };
                                }
                                const savedFollowup =
                                  followup?.planned?.taskId === savedTaskId
                                    ? followup.planned
                                    : followup?.taskId === savedTaskId
                                      ? followup
                                      : null;
                                if (!savedFollowup || savedFollowup.dueAt !== current?.dueAt)
                                  throw new Error('HISTORY_PLAN_READBACK_MISSING');
                                return {
                                  current: current?.taskId === savedTaskId ? current : undefined,
                                  apply,
                                };
                              }}
                              onApplied={(message) => {
                                focusRequest.current = {
                                  key,
                                  target:
                                    openPlan.mode === 'reschedule'
                                      ? 'planSource'
                                      : 'listReturnTarget',
                                };
                                setEditor(null);
                                setPlanRisk(clean);
                                setFeedback({ entryId: item.id, message });
                              }}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {data && (cursor || data.nextCursor) && (
        <nav className="customer-history-pagination" aria-label="Geçmiş sayfaları">
          {cursor && (
            <Button variant="outline" disabled={!!editor} onClick={() => page(null)}>
              En yeni kayıtlar
            </Button>
          )}
          {data.nextCursor && (
            <Button variant="outline" disabled={!!editor} onClick={() => page(data.nextCursor)}>
              Daha eski kayıtlar
            </Button>
          )}
        </nav>
      )}
    </section>
  );
}
