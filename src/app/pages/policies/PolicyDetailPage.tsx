import { RecordDocuments } from '../../components/RecordDocuments';
import { usePolicyAccess } from './use-policy-access';
import { PolicyCancelLink } from './PolicyCancelLink';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useEffect, useMemo, useState } from 'react';
import { PolicyVehicleSection } from './PolicyVehicleSection';
import { PolicyPartiesSection } from './PolicyPartiesSection';
import { PolicyAppendSection } from './PolicyAppendSection';
import { PolicyManagementSection } from './PolicyManagementSection';
import { PolicyLifecycleSection } from './PolicyLifecycleSection';
import type { PolicyDetailDto } from '../../../shared/types';
import { BackLink } from '../../components/layout/BackLink';
import { CustomerActivity } from '../customers/CustomerPresence';
import { PageHeader } from '../../components/layout/PageContainer';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { useCustomerResource } from '../customers/customer-resource';
import {
  customerHistoryReturn,
  customerPoliciesReturn,
  customerPoliciesUrl,
  renewalProfileReturn,
  renewalRecordReturn,
} from '../customers/customer-history-navigation';
import { policyDetailFor } from './policy-read-schemas';
import { PolicyNextSteps } from './PolicyNextSteps';
import { ReturnToWork, useWorkReturnBookmark } from '../today-work/work-navigation';
import {
  storedPolicyDate,
  policyMoney,
  policyStatusLabel,
  PolicyPeriodBadge,
  PolicyReadNotice,
} from './policy-display';
import { useCan } from '../../access';
import { renewalBrowsePageSchema } from '../renewals/renewal-browse-schemas';
const generalSection = ['general', 'Poliçe bilgileri'] as const;
const otherSections = [
  ['parties', 'Sigortalılar ve lehtarlar'],
  ['amendments', 'Zeyiller (poliçe değişiklikleri)'],
  ['external-references', 'Harici kayıt numaraları'],
  ['management', 'Sorumlu ve iptal'],
] as const;
const sections = [generalSection, ...otherSections];

function PolicyPage({ id }: { id: string }) {
  const canReadClaims = useCan('claim.read');
  const canReadRenewals = useCan('renewal.read');
  const location = useLocation();
  const navigate = useNavigate();
  const workOrigin = useWorkReturnBookmark();
  const [params] = useSearchParams();
  const vehicleReview = params.get('section') === 'vehicle';
  const section = sections.some(([key]) => key === params.get('section'))
    ? params.get('section')!
    : 'general';
  const [vehicleVisited, setVehicleVisited] = useState(section === 'general');
  useEffect(() => {
    if (section === 'general') setVehicleVisited(true);
  }, [section]);
  const decoder = useMemo(() => policyDetailFor(id), [id]);
  const state = useCustomerResource(`/api/policies/${encodeURIComponent(id)}`, decoder);
  const [refreshed, setRefreshed] = useState<PolicyDetailDto | null>(null);
  const policy = state.data
    ? refreshed && refreshed.version >= state.data.version
      ? refreshed
      : state.data
    : undefined;
  const access = usePolicyAccess(policy);
  function acceptUpdated(fresh: PolicyDetailDto) {
    if (fresh.id !== id) return;
    setRefreshed((previous) => (previous && previous.version > fresh.version ? previous : fresh));
  }
  const back: unknown = location.state?.policyList;
  const returnTo =
    typeof back === 'string' && (back === '/policies' || back.startsWith('/policies?'))
      ? back
      : '/policies';
  const listKey: unknown = location.state?.listPositionKey;
  const listState =
    returnTo === back && typeof listKey === 'string' ? { listPositionKey: listKey } : undefined;
  const profileReturn = customerPoliciesReturn(location.state, policy?.customer.id);
  const createdForCustomer = !!policy && location.state?.policyCreated === id;
  const createdFromRenewal = createdForCustomer
    ? renewalProfileReturn(location.state, policy.customer.id)
    : undefined;
  let profileUrl =
    profileReturn?.to ?? (createdForCustomer ? customerPoliciesUrl(policy.customer.id) : undefined);
  if (profileUrl && createdForCustomer) {
    const url = new URL(profileUrl, 'https://panel.invalid');
    url.searchParams.delete('after');
    url.searchParams.delete('policiesAfter');
    profileUrl = url.pathname + url.search;
  }
  const historyReturn = customerHistoryReturn(location.state, policy?.customer.id);
  const renewalReturn = renewalRecordReturn(location.state, id, 'policyId');
  const otherSection = otherSections.some(([key]) => section === key);
  const showLifecycle = (access.update && access.customer) || policy?.status !== 'ACTIVE';
  if (params.get('section') === 'cancel') {
    const origin = profileReturn
      ? { ...profileReturn, label: 'Müşterinin poliçelerine dön' }
      : returnTo === back
        ? { to: returnTo, state: listState, label: 'Poliçe listesine dön' }
        : {
            to: '/policies/' + encodeURIComponent(id),
            state: location.state,
            label: 'Poliçeye dön',
          };
    const dismiss = () => void navigate(origin.to, { state: origin.state, replace: true });
    return (
      <div className="customer-modern policy-modern policy-detail">
        <PolicyReadNotice {...state} />
        {policy && showLifecycle && !policy.archivedAt ? (
          <>
            <CustomerActivity customerId={policy.customerId} />
            <PolicyLifecycleSection
              key={id}
              policy={policy}
              onUpdated={acceptUpdated}
              direct={{ label: origin.label, dismiss }}
            />
          </>
        ) : (
          <>
            <BackLink to={origin.to} state={origin.state}>
              {origin.label}
            </BackLink>
            {policy && <p role="alert">Bu poliçe için iptal işlemi yapılamıyor.</p>}
          </>
        )}
      </div>
    );
  }
  function managementLabel(defaultLabel: string) {
    if (!access.assign)
      return policy?.status === 'ACTIVE' ? 'İptal ve kayıt düzeltme' : 'İşlem geçmişi';
    return showLifecycle ? defaultLabel : 'Poliçe sorumlusu';
  }
  function sectionLink([key, label]: (typeof sections)[number]) {
    if (key === 'management' && !access.assign && !showLifecycle) return null;
    return (
      <Link
        key={key}
        to={key === 'general' ? `/policies/${encodeURIComponent(id)}` : `?section=${key}`}
        state={location.state}
        aria-current={section === key ? 'page' : undefined}
      >
        {key === 'management' ? managementLabel(label) : label}
      </Link>
    );
  }
  return (
    <div className="customer-modern policy-modern policy-detail">
      {createdFromRenewal ? (
        <BackLink to={createdFromRenewal.to} state={createdFromRenewal.state}>
          Yenilemeye dön
        </BackLink>
      ) : profileUrl ? (
        <BackLink
          to={profileUrl}
          state={
            createdForCustomer
              ? {
                  ...(profileReturn ?? historyReturn)?.state,
                  listPositionKey: undefined,
                  savedPolicyId: id,
                }
              : { ...profileReturn?.state, selectedPolicyId: id }
          }
        >
          Müşterinin poliçelerine dön
        </BackLink>
      ) : historyReturn ? (
        <BackLink to={historyReturn.to} state={historyReturn.state}>
          Müşteri geçmişine dön
        </BackLink>
      ) : workOrigin ? (
        <ReturnToWork />
      ) : renewalReturn ? (
        <BackLink to={renewalReturn.to} state={renewalReturn.state}>
          Yenilemeye dön
        </BackLink>
      ) : (
        <BackLink to={returnTo} state={listState}>
          Poliçe listesine dön
        </BackLink>
      )}
      <PolicyReadNotice {...state} />
      {policy && (
        <>
          <div className="policy-detail-header">
            <PageHeader
              title={policy.policyNumber}
              description={`${policy.customer.displayName} · ${policy.branch.name}`}
              action={<PolicyPeriodBadge policy={policy} />}
            />
            {vehicleReview ? (
              <Button asChild variant="outline">
                <Link to={'/policies/' + encodeURIComponent(id)} state={location.state}>
                  Poliçe detayını aç
                </Link>
              </Button>
            ) : (
              section === 'general' && (
                <div className="policy-detail-actions">
                  {access.update && !policy.archivedAt && policy.status === 'ACTIVE' && (
                    <Button asChild>
                      <Link
                        to={`/policies/${encodeURIComponent(policy.id)}/edit`}
                        state={location.state}
                      >
                        Poliçeyi düzenle
                      </Link>
                    </Button>
                  )}
                  {access.update && access.customer && (
                    <PolicyCancelLink policy={policy} state={location.state} />
                  )}
                  {canReadRenewals && (
                    <PolicyRenewalLink policyId={policy.id} customerId={policy.customerId} />
                  )}
                  {!policy.archivedAt && (
                    <RecordDocuments
                      ownerType="POLICY"
                      ownerId={policy.id}
                      label={policy.policyNumber}
                      readOnly={policy.status !== 'ACTIVE'}
                    />
                  )}
                  {canReadClaims && (
                    <Button asChild variant="outline">
                      <Link to={`/claims?policyId=${encodeURIComponent(policy.id)}`}>
                        Hasar dosyaları
                      </Link>
                    </Button>
                  )}
                </div>
              )
            )}
          </div>
          {!policy.archivedAt && <CustomerActivity customerId={policy.customerId} />}
          {vehicleReview ? (
            <PolicyVehicleSection
              key={'review:' + id}
              policy={policy}
              visible
              review
              onUpdated={acceptUpdated}
            />
          ) : (
            <>
              {section === 'general' && (
                <PolicyNextSteps
                  policy={policy}
                  message={
                    location.state?.policySaved !== policy.id
                      ? undefined
                      : location.state.renewalPending === true
                        ? 'Poliçe kaydedildi. Yenileme kaydı henüz doğrulanamadı.'
                        : 'Poliçe kaydedildi ve güncel detay doğrulandı.'
                  }
                />
              )}
              {policy.archivedAt && (
                <p className="customer-legacy-hint">
                  {policy.status !== 'ACTIVE' ? `${policyStatusLabel[policy.status]} · ` : ''}
                  Bu poliçe yalnız görüntülenebilir.
                </p>
              )}
              <nav className="policy-detail-nav" aria-label="Poliçe bölümleri">
                {otherSection && sectionLink(generalSection)}
                <details className="policy-detail-more" open={otherSection}>
                  <summary>Diğer işlemler</summary>
                  <div className="policy-detail-other-nav">
                    {otherSections
                      .filter(([key]) => key === 'management' || key === 'external-references')
                      .map(sectionLink)}
                    <details className="policy-history-tools">
                      <summary>Eski kayıtlar</summary>
                      {otherSections
                        .filter(([key]) => key === 'parties' || key === 'amendments')
                        .map(sectionLink)}
                    </details>
                  </div>
                </details>
              </nav>
              {section === 'general' ? (
                <Card>
                  <CardHeader>
                    <CardTitle>Sözleşme bilgileri</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <dl className="customer-info-grid">
                      <div>
                        <dt>Müşteri</dt>
                        <dd>
                          <Link
                            className="customer-name"
                            to={`/customers/${encodeURIComponent(policy.customer.id)}`}
                            state={location.state}
                          >
                            {policy.customer.displayName}
                          </Link>
                        </dd>
                      </div>
                      <div>
                        <dt>Sigortacı</dt>
                        <dd>
                          {policy.insurer.name}
                          {policy.insurer.status === 'INACTIVE' ? ' (Pasif katalog kaydı)' : ''}
                        </dd>
                      </div>
                      <div>
                        <dt>Ürün</dt>
                        <dd>
                          {policy.product.name}
                          {policy.product.status === 'INACTIVE' ? ' (Pasif katalog kaydı)' : ''}
                        </dd>
                      </div>
                      <div>
                        <dt>Branş</dt>
                        <dd>
                          {policy.branch.name}
                          {policy.branch.status === 'INACTIVE' ? ' (Pasif katalog kaydı)' : ''}
                        </dd>
                      </div>
                      <div>
                        <dt>Ödeme yöntemi</dt>
                        <dd>
                          {policy.paymentMethod.name}
                          {policy.paymentMethod.status === 'INACTIVE'
                            ? ' (Pasif katalog kaydı)'
                            : ''}
                        </dd>
                      </div>
                      <div>
                        <dt>Başlangıç tarihi</dt>
                        <dd>{storedPolicyDate(policy.startDate)}</dd>
                      </div>
                      <div>
                        <dt>Bitiş tarihi</dt>
                        <dd>{storedPolicyDate(policy.endDate)}</dd>
                      </div>
                      <div>
                        <dt>Brüt prim</dt>
                        <dd>{policyMoney(policy.grossPremiumMinor, policy.currency)}</dd>
                      </div>
                      <div>
                        <dt>Para birimi</dt>
                        <dd>{policy.currency}</dd>
                      </div>
                      <div>
                        <dt>Taksit sayısı</dt>
                        <dd>{policy.installmentCount ?? 'Belirtilmedi'}</dd>
                      </div>
                    </dl>
                  </CardContent>
                </Card>
              ) : section === 'parties' ? (
                <PolicyPartiesSection
                  key={`parties:${id}`}
                  policy={policy}
                  onUpdated={acceptUpdated}
                />
              ) : section === 'management' ? (
                access.assign ? (
                  <PolicyManagementSection
                    key={`management:${id}`}
                    policy={policy}
                    onUpdated={acceptUpdated}
                  />
                ) : !showLifecycle ? (
                  <p>Bu poliçede yönetim işlemi yapma yetkiniz yok.</p>
                ) : null
              ) : (
                <PolicyAppendSection
                  key={`${id}:${section}`}
                  kind={section as 'amendments' | 'external-references'}
                  policy={policy}
                  onUpdated={acceptUpdated}
                />
              )}
              {vehicleVisited && (
                <PolicyVehicleSection
                  key={`vehicle:${id}`}
                  policy={policy}
                  onUpdated={acceptUpdated}
                  visible={section === 'general'}
                />
              )}
            </>
          )}
          {section === 'management' && showLifecycle && (
            <PolicyLifecycleSection
              key={`lifecycle:${id}`}
              policy={policy}
              onUpdated={acceptUpdated}
            />
          )}
        </>
      )}
    </div>
  );
}
export default function PolicyDetailPage() {
  const { policyId = '' } = useParams();
  return <PolicyPage key={policyId} id={policyId} />;
}

/** Opens the renewal that belongs to this policy, when there is one the reader may see. */
function PolicyRenewalLink({ policyId, customerId }: { policyId: string; customerId: string }) {
  const { data } = useCustomerResource(
    '/api/renewals?' + new URLSearchParams({ view: 'ALL', customerId, policyId, limit: '1' }),
    renewalBrowsePageSchema,
  );
  const renewal = data?.items.find(
    (item) => item.policy.id === policyId && item.customer.id === customerId,
  );
  if (!renewal) return null;
  return (
    <Button asChild variant="outline">
      <Link
        to={
          '/renewals/' +
          encodeURIComponent(renewal.id) +
          (renewal.isOpen ? '?section=communication' : '')
        }
      >
        Yenilemesi
      </Link>
    </Button>
  );
}
