import { RenewalReopenForm } from './RenewalReopenForm';
import { WorkStatus } from '../today-work/work-presentation';
import { useCallback, useMemo, useRef, useState } from 'react';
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
import { CustomerCallFact } from '../customers/CustomerCallFact';
import {
  customerHistoryReturn,
  customerPoliciesReturn,
} from '../customers/customer-history-navigation';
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
  return section === 'communication' ||
    section === 'followup' ||
    section === 'outcomes' ||
    section === 'renew' ||
    section === 'lost' ||
    section === 'note'
    ? section
    : 'quotes';
}

function Detail({ id }: { id: string }) {
  const route = useLocation(),
    root = '/api/renewals/' + encodeURIComponent(id);
  const navigate = useNavigate();
  const [selectedSection, setSection] = useState(() => initialRenewalSection(route.search)),
    [actionsVisited, setActionsVisited] = useState(
      selectedSection === 'followup' ||
        selectedSection === 'outcomes' ||
        selectedSection === 'renew' ||
        selectedSection === 'lost',
    ),
    [communicationVisited, setCommunicationVisited] = useState(
      selectedSection === 'communication' || selectedSection === 'note',
    ),
    [operationMessage, setOperationMessage] = useState(''),
    [actionRisk, setActionRisk] = useState<TaskOperationRisk>({ dirty: false, unresolved: false }),
    [quoteRisk, setQuoteRisk] = useState<QuoteRisk>({ dirty: false, unresolved: false }),
    [priceRisk, setPriceRisk] = useState<PriceRisk>({ dirty: false, unresolved: false }),
    [legacyVisited, setLegacyVisited] = useState(false),
    [interaction, setInteraction] = useState<InteractionRisk>('clean');
  const enteredThroughConversation = useRef(
    selectedSection === 'communication' || selectedSection === 'note',
  ).current;
  const decoder = useMemo(() => renewalDetailFor(id), [id]);
  const conversationDecoder = useMemo(() => renewalConversationFor(id), [id]);
  const detail = useCustomerResource(enteredThroughConversation ? null : root, decoder);
  const conversation = useCustomerResource(
    communicationVisited ? root + '/conversation' : null,
    conversationDecoder,
  );
  const record = enteredThroughConversation ? conversation : detail;
  const item = enteredThroughConversation ? conversation.data?.renewal : detail.data;
  const early = !!item && isEarlyForRenewal(item.renewalAvailableOn);
  const section =
    early && selectedSection === 'renew'
      ? 'quotes'
      : item &&
          !item.isOpen &&
          (selectedSection === 'followup' ||
            selectedSection === 'outcomes' ||
            selectedSection === 'renew' ||
            selectedSection === 'lost' ||
            selectedSection === 'note')
        ? 'quotes'
        : selectedSection;
  const communication = section === 'communication' || section === 'note';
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
  const returnAfter = (message: string) => {
    if (!listState) return false;
    void navigate(returnTo, { replace: true, state: { ...listState, renewalNotice: message } });
    return true;
  };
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
      {operationMessage && (
        <p role="status" className="renewal-record-card">
          {operationMessage}
        </p>
      )}
      <BackLink to={customerReturn?.to ?? returnTo} state={customerReturn?.state ?? listState}>
        {profileReturn
          ? 'Müşterinin poliçelerine dön'
          : historyReturn
            ? 'Müşteri geçmişine dön'
            : isRenewalAnalysisLocation(returnTo)
              ? 'Analize dön'
              : 'Yenilemelere dön'}
      </BackLink>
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
            description={item.policy.branchName + ' yenilemesi · ' + item.policy.number}
            action={
              !item.parentArchived && (
                <div className="renewal-quick-actions">
                  {item.isOpen && (
                    <>
                      <Button
                        disabled={early || dirty || unresolved}
                        onClick={() => {
                          setActionsVisited(true);
                          setSection('renew');
                        }}
                      >
                        Poliçeyi yenile
                      </Button>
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
                    </>
                  )}
                  <Button asChild variant={item.isOpen && !early ? 'outline' : 'default'}>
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
                      Poliçe ekle
                    </Link>
                  </Button>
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
          {early && item.isOpen && (
            <p className="renewal-window-message">
              Bu poliçe için yenileme {storedPolicyDate(item.renewalAvailableOn!)} tarihinde açılır.
            </p>
          )}
          <div className="renewal-record-card">
            <dl className="customer-info-grid renewal-record-facts renewal-key-facts">
              <div>
                <dt>
                  <CalendarDays size={16} aria-hidden="true" /> Poliçe vadesi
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
                    Mevcut poliçe
                  </Link>
                </Button>
                <Button variant="outline" disabled={dirty || unresolved} onClick={reloadRecord}>
                  Bilgileri yenile
                </Button>
              </div>
            </details>
          </div>
          {!item.isOpen && (
            <p className="renewal-record-card">
              {item.state === 'WON'
                ? 'Bu dönem için yeni poliçe kaydedildi. Sonraki dönem işlemleri yeni poliçe üzerinden yürür.'
                : item.state === 'LOST'
                  ? 'Bu dönem yenilenmedi olarak kapandı. Müşteri sonradan kararını değiştirirse bu yenilemeyi yeniden açabilirsiniz.'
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
              <div className="renewal-section-switch" role="group" aria-label="Yenileme bölümü">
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
                <Button
                  variant="ghost"
                  aria-pressed={section === 'quotes'}
                  onClick={() => setSection('quotes')}
                >
                  Teklifler
                </Button>
                {item.isOpen && (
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
              {['LOST', 'VOIDED'].includes(item.state) && (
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
                <RenewalPriceWorkspace
                  renewalId={id}
                  customerId={item.customer.id}
                  active={section === 'quotes'}
                  canOperate={() =>
                    item.isOpen &&
                    !risk.current.quote.dirty &&
                    !risk.current.quote.unresolved &&
                    risk.current.interaction === 'clean' &&
                    !risk.current.action.dirty &&
                    !risk.current.action.unresolved
                  }
                  onRisk={onPriceRisk}
                  readOnly={!item.isOpen}
                />
                <details
                  className="renewal-record-card"
                  onToggle={(e) => {
                    if (e.currentTarget.open) setLegacyVisited(true);
                  }}
                >
                  <summary>Eski teklif belgeleri</summary>
                  <p>
                    Önceden oluşturulan tekliflerin paylaşım ve poliçe bağlantıları burada korunur.
                  </p>
                  {legacyVisited && (
                    <RenewalQuotesSection
                      renewalId={id}
                      recordName={`${item.customer.displayName} · ${item.policy.number}`}
                      active={section === 'quotes'}
                      renewalVersion={item.version}
                      renewalOpen={item.isOpen}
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
                      readOnly={!item.isOpen}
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
              {actionsVisited && item.isOpen && (
                <div hidden={!isOutcome && section !== 'followup'}>
                  <RenewalActionWorkspace
                    renewalId={id}
                    showFollowup={section === 'followup'}
                    directAction={
                      section === 'renew' ? 'renew' : section === 'lost' ? 'lost' : undefined
                    }
                    lossCycleFrom={item.policy.endDate}
                    onDismissRenewal={() => {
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
                    onApplied={(message) => {
                      if (isOutcome && returnAfter(message)) return;
                      setOperationMessage(message);
                      if (section !== 'followup') setSection('quotes');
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
