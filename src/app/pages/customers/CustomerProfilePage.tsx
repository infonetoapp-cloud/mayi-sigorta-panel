import { FinanceSummary } from '../finance/FinanceSummary';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { customerListReturnState } from './customer-list-context';
import { isRecoveryAnalysisLocation } from '../../../shared/renewal-analysis';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  ArrowRight,
  Building2,
  CalendarDays,
  ChevronRight,
  Clock3,
  FilePlus2,
  NotebookPen,
  Plus,
  Contact,
  FileText,
  Hash,
  UserRound,
} from 'lucide-react';
import { z } from 'zod';
import type { CustomerDetailDto, RenewalStateCode } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { useListReturn } from '../../components/layout/use-list-return';
import {
  customerHistoryLinkState,
  customerProfileLinkState,
  renewalProfileReturn,
  renewalListReturn,
} from './customer-history-navigation';
import { RenewalStatus } from '../renewals/RenewalStatus';
import { renewalBrowsePageSchema } from '../renewals/renewal-browse-schemas';
import { BackLink } from '../../components/layout/BackLink';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/ui/card';
import { CustomerNoteWorkspace } from './CustomerNoteWorkspace';
import { CustomerContactSection } from '../../components/CustomerContactSection';
import { CustomerEditDialog } from '../../components/CustomerEditDialog';
import { CompanyContactsSection } from '../../components/CompanyContactsSection';
import { CustomerIdentitySection } from '../../components/CustomerIdentitySection';
import { CustomerExternalReferencesSection } from '../../components/CustomerExternalReferencesSection';

import { readCustomerResource, useCustomerResource } from './customer-resource';
import {
  customerDetailFor,
  relatedPoliciesFor,
  relatedRenewalsSchema,
} from './customer-read-schemas';
import { PolicyPeriodBadge, policyDate, storedPolicyDate } from '../policies/policy-display';
import { ReturnToWork, useWorkReturnBookmark } from '../today-work/work-navigation';
import { workActionHref, workActionLabel } from '../today-work/work-presentation';
import { TrackingPanel } from '../sales/TrackingPanel';
import { workTimezone } from '../today-work/task-queue-read-schema';
import { renewalStateLabels } from '../../../shared/renewal-browsing';
import { CustomerCoverage, useCustomerCoverage } from './CustomerCoverage';
import { CustomerInsurerNumbers } from './CustomerInsurerNumbers';
import { CustomerVehicles } from './CustomerVehicles';
import { SalesCasesSection } from '../sales/SalesCases';
import { RecordStatus } from '../../components/ui/record-status';
import { CustomerHistory } from './CustomerHistory';
import { CustomerActivity } from './CustomerPresence';
import { CustomerCallFact } from './CustomerCallFact';
import { CustomerBranchSummary } from './CustomerActiveBranches';
import { LoadingSkeleton } from '../../components/ui/loading-skeleton';
import { useCan, useDocumentAccess } from '../../access';
import { RecordDocuments } from '../../components/RecordDocuments';
import { PolicyCancelLink } from '../policies/PolicyCancelLink';
import { usePolicyAccess } from '../policies/use-policy-access';
import { useSelectedPolicy, useRenewalOpening } from '../policies/PolicyNextSteps';
const primarySections = [
  ['general', 'Geçmiş', undefined],
  ['contact', 'İletişim'],
  ['policies', 'Poliçeler ve yenilemeler', 'Poliçeler'],
  ['vehicles', 'Araçlar'],
  ['sales', 'Teklif geçmişi', 'Teklif geçmişi'],
] as const;
const sections = [...primarySections, ['notes', 'Not ekle']] as const;
const nextTaskFields = {
  taskId: z.string().min(1),
  title: z.string().min(1),
  dueAt: z.iso.datetime({ offset: true }),
};
const nextTaskSchema = z.object({
  timezone: workTimezone,
  task: z
    .discriminatedUnion('kind', [
      z.object({
        ...nextTaskFields,
        kind: z.literal('GENERAL'),
        caseId: z.string().min(1).nullable(),
      }),
      z.object({
        ...nextTaskFields,
        kind: z.literal('RENEWAL_FOLLOWUP'),
        renewalState: z.enum(Object.keys(renewalStateLabels) as RenewalStateCode[]),
      }),
    ])
    .nullable(),
});

function CustomerProfileBack() {
  const route = useLocation();
  const { customerId } = useParams();
  const origin = useWorkReturnBookmark();
  const renewal = renewalProfileReturn(route.state, customerId);
  const listKey = route.state?.customerProfileListPositionKey ?? route.state?.listPositionKey;
  const list = renewalListReturn({
    renewalList: route.state?.renewalList,
    listPositionKey: listKey,
  });
  if (list)
    return (
      <BackLink to={list.to} state={list.state}>
        Yenilemelere dön
      </BackLink>
    );
  if (renewal) {
    return (
      <BackLink to={renewal.to} state={renewal.state}>
        {new URLSearchParams(renewal.to.split('?')[1]).get('section') === 'communication'
          ? 'Görüşmeye dön'
          : 'Yenilemeye dön'}
      </BackLink>
    );
  }
  const analysis: unknown = route.state?.analysisCustomerList;
  if (isRecoveryAnalysisLocation(analysis)) {
    return (
      <BackLink to={analysis} state={{ listPositionKey: listKey }}>
        Analize dön
      </BackLink>
    );
  }
  if (origin) return <ReturnToWork />;
  return (
    <BackLink
      to="/customers"
      state={customerListReturnState(
        route.state?.customerProfileListPositionKey === undefined
          ? route.state?.listPositionKey
          : route.state.customerProfileListPositionKey,
      )}
    >
      Müşteri listesine dön
    </BackLink>
  );
}
function relatedPageParams(
  current: URLSearchParams,
  key: 'after' | 'policiesAfter' | 'renewalsAfter',
  cursor: string | null,
) {
  const next = new URLSearchParams(current);
  next.set('section', 'policies');
  if (cursor === null) next.delete(key);
  else next.set(key, cursor);
  return next;
}

function useCanAddPolicy() {
  return usePolicyAccess().create;
}

function RelatedPolicies({
  customerId,
  positionReady,
  archived,
  onReady,
}: {
  customerId: string;
  positionReady: boolean;
  archived: boolean;
  onReady: (ready: boolean) => void;
}) {
  const route = useLocation();
  const [params, setParams] = useSearchParams();
  const pageKey = params.has('after') && !params.has('policiesAfter') ? 'after' : 'policiesAfter';
  const access = usePolicyAccess();
  const canAddPolicy = access.create;
  const cursor = params.get(pageKey);
  const query = new URLSearchParams({
    customerId,
    pageSize: '20',
    includeLabels: 'true',
  });
  if (pageKey === 'policiesAfter') query.set('sort', 'created_at_desc');
  if (cursor) query.set('cursor', cursor);
  const decoder = useMemo(() => relatedPoliciesFor(customerId), [customerId]);
  const { data, error, loading, reload } = useCustomerResource(`/api/policies?${query}`, decoder);
  useEffect(() => onReady(!loading), [loading, onReady]);
  const highlightedPolicyId = route.state?.savedPolicyId ?? route.state?.selectedPolicyId;
  const { data: selected, loading: locating } = useSelectedPolicy(
    cursor ? null : highlightedPolicyId,
    customerId,
  );
  const opening = useRenewalOpening(selected);
  // Keep the selected record visible without changing pagination or duplicating the row.
  const rows =
    selected && data
      ? [
          {
            ...selected,
            labels: data.items.find((row) => row.id === selected.id)?.labels ??
              selected.labels ?? {
                productName: selected.product.name,
                plate: selected.vehicle?.details.plate,
                insurerName: selected.insurer.name,
                branchName: selected.branch.name,
              },
          },
          ...data.items.filter((policy) => policy.id !== selected.id),
        ]
      : data?.items;
  const { tableRegion, listUrl, listPositionKey, rememberPosition } = useListReturn(
    !loading && !locating && positionReady,
    route.pathname + route.search + '#policy',
    typeof highlightedPolicyId === 'string' ? 'policy:' + highlightedPolicyId : undefined,
  );
  const linkState = customerProfileLinkState(route.state, listUrl, listPositionKey);
  return (
    <div ref={tableRegion}>
      <Card>
        <CardHeader className="customer-section-heading">
          <CardTitle>Poliçeler</CardTitle>
          {!archived && canAddPolicy && (
            <Button asChild>
              <Link
                to={'/policies/new?customerId=' + encodeURIComponent(customerId)}
                state={linkState}
                data-list-return-target="policy:new"
                onClick={rememberPosition}
              >
                <Plus aria-hidden="true" /> Poliçe ekle
              </Link>
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {loading && <p role="status">Poliçeler yükleniyor…</p>}
          {error && (
            <div role="alert">
              <p>{error.message}</p>
              {error.status >= 500 && (
                <Button variant="outline" onClick={reload}>
                  Poliçeleri yeniden dene
                </Button>
              )}
            </div>
          )}
          {rows && !rows.length && !locating && <p>Görüntülenebilir poliçe bulunamadı.</p>}
          {rows && (
            <ul className="customer-related-list">
              {rows.map((policy) => (
                <li key={policy.id} className="customer-policy-entry">
                  <Link
                    className="customer-section-record"
                    to={'/policies/' + encodeURIComponent(policy.id)}
                    state={linkState}
                    data-list-return-target={'policy:' + policy.id}
                    onClick={rememberPosition}
                  >
                    <div className="customer-section-copy">
                      {highlightedPolicyId === policy.id && (
                        <span className="record-status" data-tone="success">
                          {route.state?.savedPolicyId === policy.id
                            ? 'Yeni kaydedildi'
                            : 'Seçili poliçe'}
                        </span>
                      )}
                      <strong>{policy.labels?.productName ?? policy.policyNumber}</strong>
                      {policy.labels?.plate && (
                        <strong className="renewal-plate">{policy.labels.plate}</strong>
                      )}
                      {policy.labels && (
                        <span>
                          {policy.policyNumber} · {policy.labels.insurerName}
                        </span>
                      )}
                      <span>Vade {storedPolicyDate(policy.endDate)}</span>
                      {selected?.id === policy.id && opening && (
                        <span>
                          Yenileme açılışı{' '}
                          <time dateTime={opening}>{storedPolicyDate(opening)}</time>
                        </span>
                      )}
                    </div>
                    <PolicyPeriodBadge policy={{ ...policy, startDate: policy.startDate ?? '' }} />
                    <ChevronRight aria-hidden="true" size={17} />
                  </Link>
                  {!archived && access.update && access.customer && (
                    <PolicyCancelLink
                      policy={policy}
                      state={linkState}
                      target={'policy:' + policy.id}
                      remember={rememberPosition}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          {(cursor || data?.hasMore) && (
            <div className="customer-pagination">
              <Button
                variant="outline"
                disabled={!cursor || loading}
                onClick={() => {
                  const firstPage = relatedPageParams(params, 'policiesAfter', null);
                  firstPage.delete('after');
                  setParams(firstPage, { state: route.state });
                }}
              >
                İlk sayfa
              </Button>
              <Button
                variant="outline"
                disabled={loading || !data?.hasMore || !data.nextCursor}
                onClick={() => {
                  if (data?.nextCursor)
                    setParams(relatedPageParams(params, pageKey, data.nextCursor), {
                      state: route.state,
                    });
                }}
              >
                Sonraki poliçeler
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
/** Renewal offers live on the renewal screen; the "Teklifler" tab points there instead of saying "none". */
function RenewalOfferLinks({ customerId }: { customerId: string }) {
  const route = useLocation();
  const [params, setParams] = useSearchParams();
  const cursor = params.get('offerRenewalsAfter');
  const query = new URLSearchParams({ view: 'OPEN', customerId });
  if (cursor) query.set('cursor', cursor);
  const { data, loading, error, reload } = useCustomerResource(
    '/api/renewals?' + query,
    renewalBrowsePageSchema,
  );
  function page(after: string | null) {
    const next = new URLSearchParams(params);
    if (after) next.set('offerRenewalsAfter', after);
    else next.delete('offerRenewalsAfter');
    setParams(next, { state: route.state });
  }
  if (error?.status === 403 || (data && !data.items.length && !cursor)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Yenileme teklifleri</CardTitle>
      </CardHeader>
      <CardContent>
        {loading && <p role="status">Açık yenilemeler yükleniyor…</p>}
        {error && (
          <div role="alert">
            Açık yenilemeler yüklenemedi.{' '}
            <Button variant="outline" onClick={reload}>
              Yeniden dene
            </Button>
          </div>
        )}
        {data && !data.items.length && <p>Bu sayfada açık yenileme kalmadı.</p>}
        <ul className="customer-related-list">
          {data?.items.map((item) => (
            <li key={item.id}>
              <Link
                className="customer-section-record"
                to={'/renewals/' + encodeURIComponent(item.id) + '?section=quotes'}
                state={route.state}
              >
                <div className="customer-section-copy">
                  <strong>
                    {[item.policy.vehicleLabel, item.policy.branchName, item.policy.number]
                      .filter(Boolean)
                      .join(' · ')}
                  </strong>
                  <span>Vade {storedPolicyDate(item.policy.endDate)} · Teklifleri aç</span>
                </div>
                <RenewalStatus state={item.state} />
                <ChevronRight aria-hidden="true" size={17} />
              </Link>
            </li>
          ))}
        </ul>
        {(cursor || data?.nextCursor) && (
          <div className="customer-pagination">
            {cursor && (
              <Button variant="outline" disabled={loading} onClick={() => page(null)}>
                İlk yenilemeler
              </Button>
            )}
            {data?.nextCursor && (
              <Button variant="outline" disabled={loading} onClick={() => page(data.nextCursor)}>
                Sonraki yenilemeler
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
function RelatedRenewals({
  customerId,
  positionReady,
}: {
  customerId: string;
  positionReady: boolean;
}) {
  const route = useLocation();
  const [params, setParams] = useSearchParams();
  const cursor = params.get('renewalsAfter');
  const { data, error, loading, reload } = useCustomerResource(
    `/api/customers/${encodeURIComponent(customerId)}/renewals${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    relatedRenewalsSchema,
  );
  const { tableRegion, listUrl, listPositionKey, rememberPosition } = useListReturn(
    !!data && positionReady,
    route.pathname + route.search + '#renewal',
  );
  const linkState = customerProfileLinkState(route.state, listUrl, listPositionKey);
  return (
    <div ref={tableRegion}>
      <Card>
        <CardHeader>
          <CardTitle>Yenilemeler</CardTitle>
        </CardHeader>
        <CardContent>
          {loading && <p role="status">Yenilemeler yükleniyor…</p>}
          {error && (
            <div role="alert">
              <p>{error.message}</p>
              {error.status >= 500 && (
                <Button variant="outline" onClick={reload}>
                  Yenilemeleri yeniden dene
                </Button>
              )}
            </div>
          )}
          {data && !data.items.length && (
            <p>
              Henüz görüntülenebilir bir yenileme kaydı yok. Yenileme dönemi yaklaşan poliçeler
              burada görünür.
            </p>
          )}
          {data && (
            <ul className="customer-related-list">
              {data.items.map((item) => (
                <li key={item.id}>
                  <Link
                    className="customer-section-record"
                    to={'/renewals/' + encodeURIComponent(item.id)}
                    state={linkState}
                    data-list-return-target={'renewal:' + item.id}
                    onClick={rememberPosition}
                  >
                    <div className="customer-section-copy">
                      <strong>
                        {[item.vehicleLabel, item.branchName, item.policyNumber]
                          .filter(Boolean)
                          .join(' · ')}
                      </strong>
                      <span>Vade {storedPolicyDate(item.policyEndDate)}</span>
                    </div>
                    <RenewalStatus state={item.state} />
                    <ChevronRight aria-hidden="true" size={17} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {(cursor || data?.nextCursor) && (
            <div className="customer-pagination">
              <Button
                variant="outline"
                disabled={!cursor || loading}
                onClick={() =>
                  setParams(relatedPageParams(params, 'renewalsAfter', null), {
                    state: route.state,
                  })
                }
              >
                İlk yenilemeler
              </Button>
              <Button
                variant="outline"
                disabled={loading || !data?.nextCursor}
                onClick={() => {
                  if (data?.nextCursor)
                    setParams(relatedPageParams(params, 'renewalsAfter', data.nextCursor), {
                      state: route.state,
                    });
                }}
              >
                Sonraki yenilemeler
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
function ManagementOption({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description: string;
  icon: typeof Contact;
  children: (setLocked: (locked: boolean) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  return (
    <>
      <button type="button" className="customer-management-item" onClick={() => setOpen(true)}>
        <Icon size={19} aria-hidden="true" />
        <span>
          <strong>{title}</strong>
          <small>{description}</small>
        </span>
        <ChevronRight size={17} aria-hidden="true" />
      </button>
      {open && (
        <CustomerEditDialog title={title} onDismiss={locked ? undefined : () => setOpen(false)}>
          {children(setLocked)}
        </CustomerEditDialog>
      )}
    </>
  );
}
function ProfileWorkspace({ customer: initialCustomer }: { customer: CustomerDetailDto }) {
  const route = useLocation();
  const [customer, setCustomer] = useState(initialCustomer);
  const canReadClaims = useCan('claim.read');
  const canWriteNote = useCan('customer.update');
  const canAddPolicy = useCanAddPolicy();
  const profileUrl = `/customers/${encodeURIComponent(customer.id)}`;
  const reloadReader = useRef<AbortController | null>(null);
  useEffect(() => () => reloadReader.current?.abort(), []);
  const [params] = useSearchParams();
  const section = route.pathname.endsWith('/advanced')
    ? 'management'
    : sections.some(([key]) => key === params.get('section'))
      ? params.get('section')!
      : 'general';
  const coverage = useCustomerCoverage(section === 'management' ? null : customer.id, 'all');
  const next = useCustomerResource(
    customer.archivedAt || section === 'management'
      ? null
      : `/api/tasks/next?customerId=${encodeURIComponent(customer.id)}`,
    nextTaskSchema,
  );
  const task = next.data?.task;
  const {
    tableRegion: managementRegion,
    listUrl: managementUrl,
    listPositionKey: managementKey,
    rememberPosition: rememberManagement,
  } = useListReturn(section === 'management');
  async function reloadCustomer() {
    reloadReader.current?.abort();
    const controller = new AbortController();
    reloadReader.current = controller;
    const fresh = await readCustomerResource(
      `/api/customers/${encodeURIComponent(customer.id)}`,
      controller.signal,
      customerDetailFor(customer.id),
    );
    controller.signal.throwIfAborted();
    setCustomer((previous) => (fresh.version >= previous.version ? fresh : previous));
  }
  const [notesVisited, setNotesVisited] = useState(section === 'notes');
  const [noteInProgress, setNoteInProgress] = useState(false);
  const [policiesReady, setPoliciesReady] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [numbersVisited, setNumbersVisited] = useState(section === 'general');
  const [vehiclesVisited, setVehiclesVisited] = useState(section === 'vehicles');
  useEffect(() => {
    if (section === 'notes') setNotesVisited(true);
    if (section === 'general') setNumbersVisited(true);
    if (section === 'vehicles') setVehiclesVisited(true);
  }, [section]);
  const customerType = customer.type === 'COMPANY' ? 'Kurumsal müşteri' : 'Bireysel müşteri';
  const RecordIcon = customer.type === 'COMPANY' ? Building2 : UserRound;
  const nearestExpiry = coverage.data?.nearestExpiry;
  const primary =
    customer.type === 'COMPANY'
      ? customer.contacts?.find((contact) => contact.isPrimary && contact.status === 'ACTIVE')
      : undefined;
  const primaryContact = primary && {
    displayName: primary.firstName + ' ' + primary.lastName,
    role: primary.role,
    phone: primary.phone,
  };
  const historyVisible = section === 'general' || section === 'notes';
  const quick = useListReturn(
    historyVisible && !coverage.loading && !next.loading,
    route.pathname + route.search + '#profile-actions',
  );
  const showNote = canWriteNote && section !== 'notes' && section !== 'management';
  const showPolicy = canAddPolicy && historyVisible;
  const showDocuments = useDocumentAccess().read && historyVisible;
  function sectionLink([key, label, short]: (typeof sections)[number]) {
    const selected = key === section || (key === 'general' && section === 'notes');
    return (
      <Link
        key={key}
        to={`${profileUrl}?section=${key}`}
        state={route.state}
        aria-label={short ? label : undefined}
        aria-current={selected ? 'page' : undefined}
      >
        {short ?? label}
      </Link>
    );
  }
  return (
    <div className="customer-modern customer-profile">
      <CustomerProfileBack />
      <div className="customer-profile-top">
        <header className="customer-profile-header">
          <div className="customer-profile-identity">
            <span className="customer-record-icon customer-profile-icon" aria-hidden="true">
              <RecordIcon size={24} />
            </span>
            <div>
              <h1>{customer.displayName}</h1>
              <p>
                {customerType}
                {customer.archivedAt && <span> · İşleme kapalı</span>}
              </p>
              {(customer.referenceName || customer.occupation) && (
                <dl className="customer-profile-demographics">
                  {customer.referenceName && (
                    <div>
                      <dt>Referans kişi</dt>
                      <dd>{customer.referenceName}</dd>
                    </div>
                  )}
                  {customer.type === 'INDIVIDUAL' && customer.occupation && (
                    <div>
                      <dt>Meslek</dt>
                      <dd>{customer.occupation}</dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          </div>
          {!customer.archivedAt && (showNote || showPolicy || showDocuments) && (
            <div className="customer-profile-actions" ref={quick.tableRegion}>
              {showNote && (
                <Button asChild variant="outline">
                  <Link to="?section=notes" state={route.state}>
                    <NotebookPen aria-hidden="true" /> {noteInProgress ? 'Nota dön' : 'Not ekle'}
                  </Link>
                </Button>
              )}
              {showDocuments && (
                <RecordDocuments
                  ownerType="CUSTOMER"
                  ownerId={customer.id}
                  label={customer.displayName}
                />
              )}
              {showPolicy && (
                <Button asChild variant={task ? 'outline' : 'default'}>
                  <Link
                    to={'/policies/new?customerId=' + encodeURIComponent(customer.id)}
                    state={customerHistoryLinkState(
                      route.state,
                      quick.listUrl,
                      quick.listPositionKey,
                    )}
                    data-list-return-target="profile:new-policy"
                    onClick={quick.rememberPosition}
                  >
                    <FilePlus2 aria-hidden="true" /> Poliçe ekle
                  </Link>
                </Button>
              )}
            </div>
          )}
        </header>
        {!customer.archivedAt && <CustomerActivity customerId={customer.id} />}
        {!customer.archivedAt && (section === 'general' || section === 'policies') && (
          <TrackingPanel customer={customer} />
        )}
        {section === 'management' && primaryContact && (
          <dl className="customer-profile-essentials customer-profile-call-only">
            <CustomerCallFact
              phone={customer.phone}
              primaryContact={primaryContact}
              customerId={customer.archivedAt ? undefined : customer.id}
              onPhoneAdded={() => void reloadCustomer()}
            />
          </dl>
        )}
        {section !== 'management' && (
          <dl className="customer-profile-essentials">
            <CustomerCallFact
              phone={customer.phone}
              primaryContact={primaryContact}
              customerId={customer.archivedAt ? undefined : customer.id}
              onPhoneAdded={() => void reloadCustomer()}
            />
            <div>
              <dt>
                <CalendarDays size={16} aria-hidden="true" /> En yakın vade
              </dt>
              <dd>
                {nearestExpiry ? (
                  <>
                    <time dateTime={nearestExpiry.endDate}>
                      {policyDate(nearestExpiry.endDate)}
                    </time>
                    <span>{nearestExpiry.productName}</span>
                  </>
                ) : coverage.loading ? (
                  'Vade alınıyor…'
                ) : coverage.error ? (
                  'Vade alınamadı'
                ) : coverage.data?.available ? (
                  'Bizde yaklaşan poliçe vadesi yok'
                ) : (
                  'Poliçe görüntüleme yetkisi gerekli'
                )}
              </dd>
            </div>
            <div>
              <dt>
                <Clock3 size={16} aria-hidden="true" /> Sıradaki iş
              </dt>
              <dd className="customer-task-summary">
                {task && next.data ? (
                  <div>
                    {task.title}
                    <time className="customer-profile-task-time" dateTime={task.dueAt}>
                      {new Intl.DateTimeFormat('tr-TR', {
                        timeZone: next.data.timezone,
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(new Date(task.dueAt))}
                    </time>
                    {Date.parse(task.dueAt) < Date.now() && (
                      <RecordStatus tone="danger">Takip gecikti</RecordStatus>
                    )}
                  </div>
                ) : next.loading ? (
                  'Takip alınıyor…'
                ) : next.error ? (
                  next.error.status === 403 ? (
                    'Takip görüntüleme yetkisi gerekli'
                  ) : (
                    'Takip alınamadı'
                  )
                ) : (
                  'Açık takip yok'
                )}
                {task && (
                  <Button asChild className="customer-profile-task-action">
                    <Link to={workActionHref(task)}>
                      {workActionLabel(task)} <ArrowRight aria-hidden="true" />
                    </Link>
                  </Button>
                )}
                {next.error && next.error.status >= 500 && (
                  <Button
                    type="button"
                    variant="outline"
                    className="customer-profile-task-action"
                    onClick={next.reload}
                  >
                    Takibi yeniden dene
                  </Button>
                )}
              </dd>
            </div>
          </dl>
        )}
        {section !== 'management' && (
          <div className="customer-profile-branches">
            <CustomerBranchSummary coverage={coverage} />
          </div>
        )}
        <nav className="customer-profile-nav" aria-label="Müşteri bölümleri">
          {primarySections.map(sectionLink)}
          <Link
            to={profileUrl + '/advanced'}
            state={route.state}
            aria-label="Diğer müşteri işlemleri"
            aria-current={section === 'management' ? 'page' : undefined}
          >
            İşlemler
          </Link>
        </nav>
      </div>
      {(section === 'general' || section === 'policies') && (
        <FinanceSummary customerId={customer.id} />
      )}
      <div className="customer-profile-content" data-overview={section === 'general' || undefined}>
        {(notesVisited || section === 'notes') && (
          <CustomerNoteWorkspace
            key={customer.id}
            customerId={customer.id}
            archived={customer.archivedAt != null}
            visible={section === 'notes'}
            onProgressChange={setNoteInProgress}
            onSaved={() => setHistoryRevision((revision) => revision + 1)}
          />
        )}
        {historyVisible && (
          <CustomerHistory
            key={historyRevision}
            customerId={customer.id}
            archived={customer.archivedAt != null}
            positionReady={!coverage.loading && !next.loading}
            composing={section === 'notes'}
            onFollowupPlanned={next.revalidate}
          />
        )}
        {section === 'management' && (
          <div
            ref={managementRegion}
            className="customer-profile-content customer-profile-sections"
          >
            <Card>
              <CardHeader className="customer-section-heading">
                <CardTitle>Müşteri işlemleri</CardTitle>
                <BackLink to={profileUrl} state={route.state}>
                  Müşteri kartına dön
                </BackLink>
              </CardHeader>
              <CardContent className="customer-management-list">
                {canReadClaims && (
                  <Link
                    className="customer-management-item"
                    to={'/claims?customerId=' + encodeURIComponent(customer.id)}
                    state={customerProfileLinkState(route.state, managementUrl, managementKey)}
                    onClick={rememberManagement}
                    data-list-return-target="customer:claims"
                  >
                    <FileText size={19} aria-hidden="true" />
                    <span>
                      <strong>Hasar dosyaları</strong>
                      <small>Müşteriye ait dosyaları aç</small>
                    </span>
                    <ChevronRight size={17} aria-hidden="true" />
                  </Link>
                )}
                {!customer.archivedAt && (
                  <>
                    <ManagementOption
                      title={customer.type === 'COMPANY' ? 'Vergi numarası' : 'Kimlik bilgileri'}
                      description={
                        customer.hasIdentity
                          ? 'Kayıtlı bilgiyi yönet'
                          : 'Henüz numara kayıtlı değil'
                      }
                      icon={Contact}
                    >
                      {(setLocked) => (
                        <CustomerIdentitySection
                          customer={customer}
                          styles={{}}
                          onCustomerReload={reloadCustomer}
                          onLockChange={setLocked}
                        />
                      )}
                    </ManagementOption>
                    <ManagementOption
                      title="Kaynak müşteri numaraları"
                      description="Diğer sistemlerdeki müşteri kayıtları"
                      icon={Hash}
                    >
                      {(setLocked) => (
                        <CustomerExternalReferencesSection
                          customer={customer}
                          onCustomerReload={reloadCustomer}
                          onLockChange={setLocked}
                        />
                      )}
                    </ManagementOption>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}
        {section === 'general' && (
          <CustomerCoverage state={coverage} showAllLink positionReady={!next.loading} />
        )}
        {customer.type === 'COMPANY' && section === 'contact' && (
          <CompanyContactsSection
            key={customer.id}
            customer={customer}
            onUpdated={(current) =>
              setCustomer((previous) => (previous.id === current.id ? current : previous))
            }
          />
        )}
        {section === 'contact' && (
          <Card>
            <CardHeader className="customer-section-heading">
              <CardTitle>İletişim bilgileri</CardTitle>
              <CustomerContactSection
                key={customer.id}
                customer={customer}
                presentation="page"
                onUpdated={(current) =>
                  setCustomer((previous) => (previous.id === current.id ? current : previous))
                }
              />
            </CardHeader>
            <CardContent>
              <dl className="customer-profile-facts">
                <div>
                  <dt>Telefon</dt>
                  <dd>
                    {customer.phone ? (
                      <a href={`tel:${customer.phone}`}>{customer.phone}</a>
                    ) : (
                      'Belirtilmedi'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>E-posta</dt>
                  <dd>
                    {customer.email ? (
                      <a href={`mailto:${customer.email}`}>{customer.email}</a>
                    ) : (
                      'Belirtilmedi'
                    )}
                  </dd>
                </div>
                {customer.type === 'INDIVIDUAL' && (
                  <div>
                    <dt>Doğum tarihi</dt>
                    <dd>
                      {customer.birthDate
                        ? customer.birthDate.split('-').reverse().join('.')
                        : 'Belirtilmedi'}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Adres</dt>
                  <dd>{customer.address || 'Belirtilmedi'}</dd>
                </div>
              </dl>
              {customer.archivedAt && (
                <p>Bu müşterinin iletişim bilgileri yalnız görüntülenebilir.</p>
              )}
            </CardContent>
          </Card>
        )}
        {(numbersVisited || section === 'general') && (
          <CustomerInsurerNumbers
            key={'insurer-numbers:' + customer.id}
            customer={customer}
            onCustomerReload={reloadCustomer}
            visible={section === 'general'}
          />
        )}
        {section === 'sales' && <RenewalOfferLinks customerId={customer.id} />}
        {section === 'sales' && (
          <SalesCasesSection
            key={`sales:${customer.id}`}
            customer={customer}
            profileSummaryReady={!coverage.loading && !next.loading}
            historyOnly
          />
        )}
        {(vehiclesVisited || section === 'vehicles') && (
          <CustomerVehicles
            key={'vehicles:' + customer.id}
            customer={customer}
            onReload={reloadCustomer}
            visible={section === 'vehicles'}
          />
        )}
        {section === 'policies' && (
          <>
            <CustomerCoverage state={coverage} showAllLink={false} countsOnly />
            <RelatedPolicies
              onReady={setPoliciesReady}
              customerId={customer.id}
              archived={!!customer.archivedAt}
              positionReady={!coverage.loading && !next.loading}
            />
            <RelatedRenewals
              customerId={customer.id}
              positionReady={policiesReady && !coverage.loading && !next.loading}
            />
          </>
        )}
      </div>
    </div>
  );
}
export default function CustomerProfilePage() {
  const { customerId = '' } = useParams();
  const decoder = useMemo(() => customerDetailFor(customerId), [customerId]);
  const { data, error, loading, reload } = useCustomerResource(
    `/api/customers/${encodeURIComponent(customerId)}`,
    decoder,
  );
  if (loading)
    return (
      <LoadingSkeleton label="Müşteri profili yükleniyor…" lines={5} className="customer-state" />
    );
  if (error || !data)
    return (
      <div role="alert" className="customer-state">
        <h1>Müşteri profili açılamadı</h1>
        <p>{error?.message ?? 'Kayıt kullanılamıyor.'}</p>
        <CustomerProfileBack />
        {error && error.status >= 500 && <Button onClick={reload}>Yeniden dene</Button>}
      </div>
    );
  return <ProfileWorkspace key={customerId} customer={data} />;
}
