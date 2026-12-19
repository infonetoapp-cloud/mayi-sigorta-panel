import { useRenewalAccess } from './use-renewal-access';
import { usePolicyAccess } from '../policies/use-policy-access';
import { RenewalReopenForm } from './RenewalReopenForm';
import { SavedPolicyReceipt, type SavedPolicy } from '../policies/PolicyNextSteps';
import { WorkStatus } from '../today-work/work-presentation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Building2, CalendarClock, CalendarDays } from 'lucide-react';
import { BackLink } from '../../components/layout/BackLink';
import { isRenewalAnalysisLocation } from '../../../shared/renewal-analysis';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { useCustomerResource, readCustomerResource } from '../customers/customer-resource';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { CustomerBranchSummary } from '../customers/CustomerActiveBranches';
import { useCustomerCoverage } from '../customers/CustomerCoverage';
import { CustomerActivity } from '../customers/CustomerPresence';
import { CustomerCallFact } from '../customers/CustomerCallFact';
import {
  customerHistoryReturn,
  customerPoliciesReturn,
} from '../customers/customer-history-navigation';
import { vehicleIssueLabels } from '../../../shared/vehicle-review';
import { VehicleSummary } from '../customers/VehicleFields';
import { policyMoney, storedPolicyDate } from '../policies/policy-display';
import { RenewalQuotesSection, type QuoteRisk } from '../today-work/RenewalQuotesSection';
import { RenewalInteractionsSection } from '../today-work/RenewalInteractionsSection';
import { interactionTime, type InteractionRisk } from '../today-work/interaction-model';
import { RenewalStatus } from './RenewalStatus';
import { deadlinePresentation, isEarlyForRenewal } from './renewal-deadline';
import { RenewalDeadlineStatus } from './RenewalDeadlineStatus';
import { renewalConversationFor, renewalDetailFor } from './renewal-browse-schemas';
import { RenewalActionWorkspace } from './RenewalActionWorkspace';
import type { TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { RenewalPriceWorkspace } from '../sales/RenewalPriceWorkspace';
import type { PriceRisk } from '../sales/SalesPricesSection';
import { LoadingSkeleton } from '../../components/ui/loading-skeleton';

function initialRenewalSection(search: string) {
  const section = new URLSearchParams(search).get('section');
  return section === 'quotes' ||
    section === 'followup' ||
    section === 'outcomes' ||
    section === 'renew' ||
    section === 'lost' ||
    section === 'note'
    ? section
    : 'communication';
}

function Detail({ id }: { id: string }) {
  const access = usePolicyAccess();
  const allowed = useRenewalAccess();
  const route = useLocation(),
    root = '/api/renewals/' + encodeURIComponent(id);
  const navigate = useNavigate();
  const [issueRequest, setIssueRequest] = useState<{ revisionId: string; n: number }>();
  const issueSequence = useRef(0);
  const selectedSection = initialRenewalSection(route.search);
  function setSection(next: ReturnType<typeof initialRenewalSection>) {
    const search = new URLSearchParams(route.search);
    search.set('section', next);
    // Refresh keeps the current tab. Back still returns to the originating list or customer.
    void navigate(
      { pathname: route.pathname, search: '?' + search, hash: route.hash },
      {
        replace: true,
        state: route.state,
        preventScrollReset: true,
      },
    );
  }
  const [actionsVisited, setActionsVisited] = useState(
      selectedSection === 'followup' ||
        selectedSection === 'outcomes' ||
        selectedSection === 'renew' ||
        selectedSection === 'lost',
    ),
    [communicationVisited, setCommunicationVisited] = useState(
      selectedSection === 'communication' || selectedSection === 'note',
    ),
    [operationMessage, setMessage] = useState(''),
    [savedPolicy, setSavedPolicy] = useState<SavedPolicy>(),
    [actionRisk, setActionRisk] = useState<TaskOperationRisk>({ dirty: false, unresolved: false }),
    [quoteRisk, setQuoteRisk] = useState<QuoteRisk>({ dirty: false, unresolved: false }),
    [priceRisk, setPriceRisk] = useState<PriceRisk>({ dirty: false, unresolved: false }),
    [legacyVisited, setLegacyVisited] = useState(false),
    [interaction, setInteraction] = useState<InteractionRisk>('clean');
  const enteredThroughConversation = useRef(
    new URLSearchParams(route.search).get('section') === 'communication' ||
      selectedSection === 'note',
  ).current;
  const decoder = useMemo(() => renewalDetailFor(id), [id]);
  const conversationDecoder = useMemo(() => renewalConversationFor(id), [id]);
  const detail = useCustomerResource(enteredThroughConversation ? null : root, decoder);
  const conversation = useCustomerResource(
    communicationVisited &&
      (enteredThroughConversation ||
        (detail.data && !detail.data.parentArchived && detail.data.policy.status === 'ACTIVE'))
      ? root + '/conversation'
      : null,
    conversationDecoder,
  );
  const record = enteredThroughConversation ? conversation : detail;
  const item = enteredThroughConversation ? conversation.data?.renewal : detail.data;
  const early = !!item && isEarlyForRenewal(item.renewalAvailableOn);
  const section =
    ((early || !allowed.renew) && selectedSection === 'renew') ||
    (!allowed.lost && selectedSection === 'lost') ||
    (!allowed.followup && selectedSection === 'followup') ||
    (selectedSection === 'outcomes' && !(allowed.renew && allowed.lost))
      ? 'communication'
      : item &&
          !item.isOpen &&
          (selectedSection === 'followup' ||
            selectedSection === 'outcomes' ||
            selectedSection === 'renew' ||
            selectedSection === 'lost' ||
            selectedSection === 'note')
        ? 'communication'
        : selectedSection;
  const communication = section === 'communication' || section === 'note';
  useEffect(() => {
    if (communication) setCommunicationVisited(true);
  }, [communication]);
  const isOutcome = section === 'outcomes' || section === 'renew' || section === 'lost';
  const separateCoverage = useCustomerCoverage(
    enteredThroughConversation ? null : (item?.customer.id ?? null),
    'all',
  );
  const coverage =
    enteredThroughConversation || communication
      ? {
          data: conversation.data?.branches,
          loading: conversation.loading,
          error: conversation.error,
        }
      : separateCoverage;
  const followupTask = conversation.data?.followup;
  function reloadRecord() {
    record.reload();
    if (!enteredThroughConversation) conversation.revalidate();
  }
  const sourceParams = new URLSearchParams(route.search);
  sourceParams.set('section', section);
  const sourceUrl = route.pathname + '?' + sourceParams;
  const sourcePosition: unknown = route.state?.renewalDetailsPositionKey;
  const { page, tableRegion, advanced, listPositionKey, rememberPosition } = useListReturn(
    !!item && !coverage.loading,
    sourceUrl,
    undefined,
    typeof sourcePosition === 'string' ? sourcePosition : undefined,
  );
  const risk = useRef({ quote: quoteRisk, prices: priceRisk, interaction, action: actionRisk });
  risk.current = { quote: quoteRisk, prices: priceRisk, interaction, action: actionRisk };
  const onPriceRisk = useCallback(
    (next: PriceRisk) =>
      setPriceRisk((old) =>
        old.dirty === next.dirty && old.unresolved === next.unresolved ? old : next,
      ),
    [],
  );
  const onActionRisk = useCallback(
    (r: TaskOperationRisk) =>
      setActionRisk((old) => (old.dirty === r.dirty && old.unresolved === r.unresolved ? old : r)),
    [],
  );
  const onQuoteRisk = useCallback(
    (next: QuoteRisk) =>
      setQuoteRisk((old) =>
        old.dirty === next.dirty && old.unresolved === next.unresolved ? old : next,
      ),
    [],
  );
  const onInteraction = useCallback((next: InteractionRisk) => setInteraction(next), []);
  const dirty = quoteRisk.dirty || priceRisk.dirty || interaction !== 'clean' || actionRisk.dirty,
    unresolved =
      quoteRisk.unresolved ||
      priceRisk.unresolved ||
      interaction === 'uncertain' ||
      interaction === 'saved-unread' ||
      actionRisk.unresolved;
  const back: unknown = route.state?.renewalList,
    returnTo =
      typeof back === 'string' &&
      (back === '/renewals' || back.startsWith('/renewals?') || isRenewalAnalysisLocation(back))
        ? back
        : '/renewals';
  const deadline = item?.isOpen ? deadlinePresentation(item.policy.endDate) : undefined;
  const profileReturn = customerPoliciesReturn(route.state, item?.customer.id);
  const historyReturn = customerHistoryReturn(route.state, item?.customer.id);
  const customerReturn = profileReturn ?? historyReturn;
  const listKey: unknown = route.state?.listPositionKey;
  const listState =
    returnTo === back && typeof listKey === 'string' ? { listPositionKey: listKey } : undefined;
  function setOperationMessage(message: string, saved?: SavedPolicy) {
    setMessage(message);
    setSavedPolicy(saved);
  }
  const returnAfter = (message: string, saved?: SavedPolicy) => {
    if (!listState) return false;
    // Keep the filters but show the receipt instead of scrolling to a now-closed row.
    void navigate(returnTo, {
      replace: true,
      state: { ...(saved ? { savedPolicy: saved } : listState), renewalNotice: message },
    });
    return true;
  };
  const separate = item?.isOpen && !early && allowed.renew;
  const quickLoss =
    route.state?.inbox === true &&
    section === 'lost' &&
    item?.isOpen &&
    allowed.lost &&
    !item.parentArchived &&
    item.policy.status === 'ACTIVE';
  const newPolicyLink = item && !item.parentArchived && access.create && (
    <Button
      asChild
      variant={item.state === 'WON' || (item.isOpen && !early) ? 'outline' : 'default'}
    >
      <Link
        to={'/policies/new?customerId=' + encodeURIComponent(item.customer.id)}
        state={{
          renewalOrigin: {
            customerId: item.customer.id,
            to: sourceUrl,
            state: { ...route.state, renewalDetailsPositionKey: listPositionKey },
          },
        }}
        data-list-return-target={id + ':new-policy'}
        aria-disabled={unresolved || undefined}
        onClick={(event) => {
          if (unresolved) event.preventDefault();
          else rememberPosition(event);
        }}
      >
        {item.state === 'WON' || separate ? 'Ayrı poliçe ekle' : 'Poliçe ekle'}
      </Link>
    </Button>
  );
  return (
    <div
      ref={page}
      className="customer-modern crm-workspace employee-workspace renewal-browsing renewal-detail"
    >
      <CustomerNumberGuard
        protectSearch
        label={priceRisk.dirty || priceRisk.unresolved ? 'Teklif kaydı' : 'Yenileme işlemi'}
        dirty={dirty}
        unresolved={unresolved}
        returnTarget={customerReturn ?? (listState && { to: returnTo, state: listState })}
      />
      {savedPolicy ? (
        <SavedPolicyReceipt {...savedPolicy} message={operationMessage} />
      ) : (
        operationMessage && (
          <p role="status" className="renewal-record-card">
            {operationMessage}
          </p>
        )
      )}
      <div className="renewal-list-back">
        <BackLink to={customerReturn?.to ?? returnTo} state={customerReturn?.state ?? listState}>
          {profileReturn
            ? 'Müşterinin poliçelerine dön'
            : historyReturn
              ? 'Müşteri geçmişine dön'
              : isRenewalAnalysisLocation(returnTo)
                ? 'Analize dön'
                : 'Yenilemelere dön'}
        </BackLink>
      </div>
      {record.loading && <p role="status">Yenileme yükleniyor…</p>}
      {record.error && (
        <div>
          <p role="alert">{record.error.message}</p>
          {record.error.status >= 500 && (
            <Button variant="outline" onClick={reloadRecord}>
              Yenilemeyi yeniden yükle
            </Button>
          )}
        </div>
      )}
      {item && (
        <>
          <PageHeader
            title={item.customer.displayName}
            description={[
              item.policy.branchName + ' yenilemesi',
              item.policy.vehicleLabel,
              item.policy.number,
              quickLoss ? storedPolicyDate(item.policy.endDate) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            action={
              !(route.state?.inbox === true && isOutcome) &&
              !item.parentArchived && (
                <div className="renewal-quick-actions">
                  {item.isOpen && allowed.renew && (
                    <Button
                      disabled={early || dirty || unresolved}
                      onClick={() => {
                        setIssueRequest(undefined);
                        setActionsVisited(true);
                        setSection('renew');
                      }}
                    >
                      Poliçeyi yenile
                    </Button>
                  )}
                  {item.isOpen && allowed.lost && (
                    <Button
                      variant="outline"
                      disabled={dirty || unresolved}
                      onClick={() => {
                        setActionsVisited(true);
                        setSection('lost');
                      }}
                    >
                      Yenilenmedi olarak kaydet
                    </Button>
                  )}
                  {!separate && newPolicyLink}
                </div>
              )
            }
            status={
              deadline ? (
                <RenewalDeadlineStatus {...deadline} prominent />
              ) : (
                <RenewalStatus state={item.state} />
              )
            }
          />
          {!item.parentArchived && <CustomerActivity customerId={item.customer.id} />}
          {item.isOpen && item.policy.vehicleIssue && (
            <div className="vehicle-review-help">
              <strong>{vehicleIssueLabels[item.policy.vehicleIssue]}</strong>
              {' · '}
              <Link
                className="vehicle-review-link"
                to={'/policies/' + encodeURIComponent(item.policy.id) + '?section=vehicle'}
                state={{
                  renewalOrigin: {
                    policyId: item.policy.id,
                    to: sourceUrl,
                    state: { ...route.state, renewalDetailsPositionKey: listPositionKey },
                  },
                }}
                data-list-return-target={id + ':vehicle'}
                onClick={rememberPosition}
              >
                Araç bağlantısını kontrol et
              </Link>
            </div>
          )}
          {!savedPolicy && item.state === 'WON' && item.issuedPolicyId && (
            <SavedPolicyReceipt policyId={item.issuedPolicyId} customerId={item.customer.id} />
          )}
          {early && item.isOpen && (
            <p className="renewal-window-message">
              Bu poliçe için yenileme {storedPolicyDate(item.renewalAvailableOn!)} tarihinde açılır.
            </p>
          )}
          {!quickLoss && (
            <div className="renewal-record-card renewal-overview">
              <dl className="customer-info-grid renewal-record-facts renewal-key-facts">
                <div>
                  <dt>
                    <CalendarDays size={16} aria-hidden="true" />{' '}
                    {item.state === 'WON' ? 'Önceki poliçenin bitişi' : 'Poliçe vadesi'}
                  </dt>
                  <dd>
                    <time dateTime={item.policy.endDate}>
                      {storedPolicyDate(item.policy.endDate)}
                    </time>
                  </dd>
                </div>
                {item.isOpen && section === 'communication' && (
                  <div>
                    <dt>
                      <CalendarClock size={16} aria-hidden="true" /> Sonraki takip
                    </dt>
                    <dd>
                      {followupTask?.dueAt ? (
                        <span className="renewal-next-followup">
                          <time dateTime={followupTask.dueAt}>
                            {interactionTime(followupTask.dueAt)}
                          </time>
                          {Date.parse(followupTask.dueAt) < Date.now() && (
                            <WorkStatus bucket="OVERDUE" />
                          )}
                        </span>
                      ) : conversation.loading ? (
                        <LoadingSkeleton label="Takip bilgisi yükleniyor…" lines={1} />
                      ) : conversation.error || conversation.data?.followupUnavailable ? (
                        'Takip bilgisi alınamadı'
                      ) : (
                        'Açık takip yok'
                      )}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>
                    <Building2 size={16} aria-hidden="true" /> Sigorta şirketi
                  </dt>
                  <dd>{item.policy.insurerName}</dd>
                </div>
                <CustomerCallFact
                  key={'call:' + item.customer.id}
                  customerId={item.customer.id}
                  phone={item.phone}
                  primaryContact={followupTask?.primaryContact}
                />
              </dl>
              <CustomerBranchSummary coverage={coverage} />
              <details className="renewal-record-more" ref={advanced}>
                <summary>Poliçe ve müşteri bilgileri</summary>
                <dl className="customer-info-grid renewal-record-facts">
                  <div>
                    <dt>Şirket müşteri no</dt>
                    <dd>{item.insurerCustomerNumber ?? 'Belirtilmedi'}</dd>
                  </div>
                  <div>
                    <dt>Başlangıç</dt>
                    <dd>{storedPolicyDate(item.policy.startDate)}</dd>
                  </div>
                  <div>
                    <dt>Önceki prim</dt>
                    <dd>{policyMoney(item.policy.grossPremiumMinor, item.policy.currency)}</dd>
                  </div>
                  <div>
                    <dt>Referans kişi</dt>
                    <dd>{item.referenceName ?? 'Belirtilmedi'}</dd>
                  </div>
                  <div>
                    <dt>E-posta</dt>
                    <dd>{item.email ?? 'Belirtilmedi'}</dd>
                  </div>
                </dl>
                {item.vehicle && (
                  <section aria-label="Yenilenecek poliçenin aracı">
                    <h2>Mevcut poliçenin araç bilgileri</h2>
                    <VehicleSummary details={item.vehicle.details} />
                  </section>
                )}
                <div className="customer-form-actions" ref={tableRegion}>
                  {separate && newPolicyLink}
                  <Button asChild variant="outline">
                    <Link
                      to={'/customers/' + encodeURIComponent(item.customer.id)}
                      state={{
                        renewalOrigin: {
                          customerId: item.customer.id,
                          to: sourceUrl,
                          state: { ...route.state, renewalDetailsPositionKey: listPositionKey },
                        },
                      }}
                      data-list-return-target={id + ':customer-card'}
                      onClick={rememberPosition}
                    >
                      Müşteri kartı
                    </Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link
                      to={'/policies/' + encodeURIComponent(item.policy.id)}
                      state={{
                        renewalOrigin: {
                          policyId: item.policy.id,
                          to: sourceUrl,
                          state: { ...route.state, renewalDetailsPositionKey: listPositionKey },
                        },
                      }}
                      data-list-return-target={id + ':policy'}
                      onClick={rememberPosition}
                    >
                      {item.state === 'WON' ? 'Önceki poliçe' : 'Mevcut poliçe'}
                    </Link>
                  </Button>
                  <Button variant="outline" disabled={dirty || unresolved} onClick={reloadRecord}>
                    Bilgileri yenile
                  </Button>
                </div>
              </details>
            </div>
          )}
          {!item.isOpen && (
            <p className="renewal-record-card">
              {item.state === 'WON'
                ? 'Bu dönem için yeni poliçe kaydedildi. Sonraki dönem işlemleri yeni poliçe üzerinden yürür.'
                : item.state === 'LOST'
                  ? allowed.reopen
                    ? 'Bu dönem yenilenmedi olarak kapandı. Müşteri sonradan kararını değiştirirse bu yenilemeyi yeniden açabilirsiniz.'
                    : 'Bu dönem yenilenmedi olarak kapandı. Müşteri kararını değiştirirse yetkili bir çalışan yenilemeyi yeniden açabilir.'
                  : 'Bu yenileme işlem için kapalıdır. Kayıtlı bilgileri inceleyebilirsiniz.'}
              {item.closedAt && (
                <small className="renewal-closure-facts">
                  {[
                    item.state === 'LOST' &&
                      'Neden: ' +
                        (item.closure?.reason ?? 'belirtilmedi') +
                        (item.closure?.note ? ` (${item.closure.note})` : ''),
                    'Kapanış: ' + interactionTime(item.closedAt),
                    item.closure?.closedByName && 'Kapatan: ' + item.closure.closedByName,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              )}
            </p>
          )}
          {item.parentArchived || item.policy.status !== 'ACTIVE' ? (
            <div>
              <p>
                Bu yenilemenin müşteri veya poliçe kaydı işleme kapalı. Özet yalnız
                görüntülenebilir.
              </p>
              <RenewalPriceWorkspace
                renewalId={id}
                customerId={item.customer.id}
                active
                readOnly
                canOperate={() => false}
                onRisk={onPriceRisk}
              />
            </div>
          ) : (
            <>
              <div
                hidden={route.state?.inbox === true && isOutcome}
                className="renewal-section-switch"
                role="group"
                aria-label="Yenileme bölümü"
              >
                <Button
                  variant="ghost"
                  aria-pressed={communication}
                  onClick={() => {
                    if (communicationVisited && section !== 'communication')
                      conversation.revalidate();
                    setCommunicationVisited(true);
                    setSection('communication');
                  }}
                >
                  Görüşmeler
                </Button>
                {allowed.readQuotes && (
                  <Button
                    variant="ghost"
                    aria-pressed={section === 'quotes'}
                    onClick={() => setSection('quotes')}
                  >
                    Teklif geçmişi
                  </Button>
                )}
                {item.isOpen && allowed.followup && (
                  <>
                    <Button
                      variant="ghost"
                      aria-pressed={section === 'followup'}
                      onClick={() => {
                        setActionsVisited(true);
                        setSection('followup');
                      }}
                    >
                      Takip
                    </Button>
                  </>
                )}
              </div>
              {allowed.reopen && ['LOST', 'VOIDED'].includes(item.state) && (
                <RenewalReopenForm
                  renewalId={id}
                  recordName={`${item.customer.displayName} · ${item.policy.number}`}
                  onRisk={onActionRisk}
                  canOperate={() =>
                    !risk.current.quote.dirty &&
                    !risk.current.quote.unresolved &&
                    !risk.current.prices.dirty &&
                    !risk.current.prices.unresolved &&
                    risk.current.interaction === 'clean'
                  }
                  onApplied={(message) => {
                    onActionRisk({ dirty: false, unresolved: false });
                    setOperationMessage(message);
                    reloadRecord();
                  }}
                />
              )}
              <div hidden={section !== 'quotes'}>
                {!allowed.readQuotes ? (
                  <p>Teklifleri görüntüleme yetkiniz yok.</p>
                ) : (
                  <>
                    <RenewalPriceWorkspace
                      renewalId={id}
                      customerId={item.customer.id}
                      active={section === 'quotes'}
                      onIssue={
                        item.isOpen && !early && allowed.renew && access.create
                          ? (price) => {
                              if (dirty || unresolved) return;
                              setIssueRequest({
                                revisionId: price.revisionId,
                                n: ++issueSequence.current,
                              });
                              setActionsVisited(true);
                              setSection('renew');
                            }
                          : undefined
                      }
                      canOperate={() =>
                        item.isOpen &&
                        !risk.current.quote.dirty &&
                        !risk.current.quote.unresolved &&
                        risk.current.interaction === 'clean' &&
                        !risk.current.action.dirty &&
                        !risk.current.action.unresolved
                      }
                      onRisk={onPriceRisk}
                      readOnly
                    />
                    <details
                      className="renewal-record-card"
                      onToggle={(e) => {
                        if (e.currentTarget.open) setLegacyVisited(true);
                      }}
                    >
                      <summary>Eski teklif belgeleri</summary>
                      <p>
                        Önceden oluşturulan tekliflerin paylaşım ve poliçe bağlantıları burada
                        korunur.
                      </p>
                      {legacyVisited && (
                        <RenewalQuotesSection
                          renewalId={id}
                          recordName={`${item.customer.displayName} · ${item.policy.number}`}
                          active={section === 'quotes'}
                          renewalVersion={item.version}
                          renewalOpen={false}
                          canOperate={() =>
                            item.isOpen &&
                            risk.current.interaction === 'clean' &&
                            !risk.current.action.dirty &&
                            !risk.current.action.unresolved &&
                            !risk.current.prices.dirty &&
                            !risk.current.prices.unresolved
                          }
                          compareRenewal={async (signal) => {
                            const current = await readCustomerResource(root, signal, decoder);
                            return current.isOpen ? current.version : null;
                          }}
                          onRisk={onQuoteRisk}
                        />
                      )}
                    </details>
                  </>
                )}
              </div>
              <div hidden={!communication}>
                <fieldset
                  className="renewal-operation-boundary"
                  disabled={
                    quoteRisk.dirty ||
                    quoteRisk.unresolved ||
                    priceRisk.dirty ||
                    priceRisk.unresolved ||
                    actionRisk.dirty ||
                    actionRisk.unresolved
                  }
                >
                  {communicationVisited && conversation.loading && (
                    <p role="status">Görüşme kayıtları yükleniyor…</p>
                  )}
                  {communicationVisited && !conversation.loading && (
                    <RenewalInteractionsSection
                      renewalId={id}
                      recordName={`${item.customer.displayName} · ${item.policy.number}`}
                      readOnly={!item.isOpen || !allowed.note}
                      followupLatest={item.policy.endDate}
                      initialHistory={conversation.data?.history ?? null}
                      quickNote={section === 'note'}
                      onQuickDone={(message) => {
                        if (message && returnAfter(message)) return;
                        if (message) setOperationMessage(message);
                        setSection('communication');
                      }}
                      followupTask={
                        followupTask && !followupTask.needsReassignment ? followupTask : undefined
                      }
                      onFollowupSaved={conversation.revalidate}
                      onRiskChange={onInteraction}
                    />
                  )}
                </fieldset>
              </div>
              {actionsVisited &&
                item.isOpen &&
                (allowed.followup || allowed.renew || allowed.lost) && (
                  <div
                    hidden={!isOutcome && section !== 'followup'}
                    className={section === 'renew' ? 'renewal-issue-active' : undefined}
                  >
                    <RenewalActionWorkspace
                      renewalId={id}
                      showFollowup={section === 'followup'}
                      issueRequest={section === 'renew' ? issueRequest : undefined}
                      directAction={
                        section === 'renew' ? 'renew' : section === 'lost' ? 'lost' : undefined
                      }
                      recoverFollowup={
                        route.state?.inbox === true && isOutcome && allowed.followup
                          ? () => setSection('followup')
                          : undefined
                      }
                      quickLoss={quickLoss}
                      lossCycleFrom={item.policy.endDate}
                      returnToList={
                        route.state?.inbox === true
                          ? () => void navigate(returnTo, { state: listState })
                          : undefined
                      }
                      onDismissRenewal={() => {
                        if (issueRequest) {
                          setIssueRequest(undefined);
                          setSection('quotes');
                          return;
                        }
                        setCommunicationVisited(true);
                        setSection('communication');
                      }}
                      onRisk={onActionRisk}
                      canOperate={() =>
                        item.isOpen &&
                        !risk.current.quote.dirty &&
                        !risk.current.quote.unresolved &&
                        !risk.current.prices.dirty &&
                        !risk.current.prices.unresolved &&
                        risk.current.interaction === 'clean'
                      }
                      onApplied={(message, policyId) => {
                        const saved = policyId
                          ? { policyId, customerId: item.customer.id }
                          : undefined;
                        if (isOutcome && returnAfter(message, saved)) return;
                        setOperationMessage(message, saved);
                        if (section !== 'followup') {
                          setCommunicationVisited(true);
                          setSection('communication');
                        }
                        record.revalidate();
                        if (!enteredThroughConversation) conversation.revalidate();
                      }}
                    />
                  </div>
                )}
            </>
          )}
        </>
      )}
    </div>
  );
}
export default function RenewalDetailPage() {
  const { renewalId = '' } = useParams();
  return <Detail key={renewalId} id={renewalId} />;
}
