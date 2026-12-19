import { usePolicyAccess } from './use-policy-access';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { ChevronRight, Search } from 'lucide-react';
import { useCan } from '../../access';
import { formatPhone } from '../../../shared/phone';
import type { PolicyDetailDto } from '../../../shared/types';
import { PageHeader } from '../../components/layout/PageContainer';
import { BackLink } from '../../components/layout/BackLink';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { useCustomerResource } from '../customers/customer-resource';
import {
  customerPolicyFormReturn,
  customerPoliciesUrl,
  renewalProfileReturn,
} from '../customers/customer-history-navigation';
import { PolicyReadNotice } from './policy-display';
import { PolicyForm } from './PolicyForm';
import {
  policyDetailFor,
  policyFormCatalogsSchema,
  policyFormCustomerFor,
  policyFormCustomersSchema,
} from './policy-read-schemas';
function ReadyForm({
  customer,
  policy,
}: {
  customer: { id: string; displayName: string };
  policy?: PolicyDetailDto;
}) {
  const state = useCustomerResource('/api/catalogs/selectable', policyFormCatalogsSchema);
  return (
    <>
      <PolicyReadNotice {...state} />
      {state.data && <PolicyForm customer={customer} policy={policy} catalogs={state.data} />}
    </>
  );
}
function CustomerOrigin({ id }: { id: string }) {
  const decoder = useMemo(() => policyFormCustomerFor(id), [id]);
  const state = useCustomerResource(`/api/customers/${encodeURIComponent(id)}`, decoder);
  return (
    <>
      <PolicyReadNotice {...state} />
      {state.data &&
        (state.data.archivedAt ? (
          <p role="alert">Kaynak müşteri kullanılamıyor; yeni poliçe oluşturulamaz.</p>
        ) : (
          <ReadyForm customer={state.data} />
        ))}
    </>
  );
}
function NewPolicy({ origin }: { origin: string | null }) {
  return origin !== null ? <CustomerOrigin id={origin} /> : <CustomerPicker />;
}
function CustomerPicker() {
  const canCreate = useCan('customer.create');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const term = search.trim();
  const short = term.length > 0 && !/[\p{L}\p{N}]{2}/u.test(term);
  useEffect(() => {
    if (short || term === query) return;
    const timer = setTimeout(() => setQuery(term), 300);
    return () => clearTimeout(timer);
  }, [term, query, short]);
  const params = new URLSearchParams({ limit: '20' });
  if (query) params.set('search', query);
  const waiting = term !== query;
  const choices = useCustomerResource(
    short || waiting ? null : '/api/customers?' + params,
    policyFormCustomersSchema,
  );
  return (
    <section className="policy-picker" aria-label="Poliçe müşterisi">
      <div className="policy-picker-title">
        <h2>Müşteri seçin</h2>
        {canCreate && (
          <Button variant="outline" asChild>
            <Link to="/customers/new">Yeni müşteri ekle</Link>
          </Button>
        )}
      </div>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!short) {
            if (waiting) setQuery(term);
            else choices.reload();
          }
        }}
      >
        <label className="sr-only" htmlFor="policy-customer-search">
          Müşteri ara
        </label>
        <Input
          id="policy-customer-search"
          type="search"
          autoComplete="off"
          value={search}
          maxLength={200}
          placeholder="Ad, telefon, plaka veya poliçe no"
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="submit" aria-label="Müşterileri ara" disabled={short}>
          <Search aria-hidden="true" />
          Ara
        </Button>
      </form>
      {short ? (
        <p role="status">En az iki harf veya rakam girin.</p>
      ) : waiting ? (
        <p role="status">Müşteriler aranıyor…</p>
      ) : (
        <>
          <PolicyReadNotice {...choices} />
          {choices.data &&
            (choices.data.items.length ? (
              <>
                {choices.data.hasMore && (
                  <p>İlk 20 kayıt gösteriliyor. Aramayı daraltabilirsiniz.</p>
                )}
                <ul>
                  {choices.data.items.map((item) => {
                    const detail = (
                      <span>
                        <strong>{item.displayName}</strong>
                        <small>
                          {item.type === 'COMPANY'
                            ? 'Kurumsal'
                            : item.type === 'INDIVIDUAL'
                              ? 'Bireysel'
                              : ''}
                          {item.phone ? ' · ' + formatPhone(item.phone) : ''}
                        </small>
                      </span>
                    );
                    return (
                      <li key={item.id}>
                        {item.archivedAt ? (
                          <div>{detail}İşleme kapalı</div>
                        ) : (
                          <Link
                            to={'/policies/new?customerId=' + encodeURIComponent(item.id)}
                            state={{ pickedForPolicy: true }}
                          >
                            {detail}
                            <ChevronRight aria-hidden="true" size={18} />
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <p role="status">Müşteri bulunamadı. Adı veya telefonu kontrol edin.</p>
            ))}
        </>
      )}
    </section>
  );
}
function EditPolicy({ id }: { id: string }) {
  const decoder = useMemo(() => policyDetailFor(id), [id]);
  const state = useCustomerResource(`/api/policies/${encodeURIComponent(id)}`, decoder);
  const access = usePolicyAccess(state.data);
  return (
    <>
      <PolicyReadNotice {...state} />
      {state.data &&
        (!access.update ? (
          <p role="alert">Bu poliçeyi düzenleme yetkiniz yok.</p>
        ) : state.data.archivedAt || state.data.status !== 'ACTIVE' ? (
          <p role="alert">İşleme kapalı, iptal edilmiş veya geçersiz poliçeler düzenlenemez.</p>
        ) : (
          <ReadyForm policy={state.data} customer={state.data.customer} />
        ))}
    </>
  );
}
export default function PolicyFormPage() {
  const { policyId } = useParams();
  const access = usePolicyAccess();
  const [params] = useSearchParams();
  const origin = params.get('customerId');
  const location = useLocation();
  const profileReturn = customerPolicyFormReturn(location.state, origin ?? undefined);
  const renewalReturn = profileReturn
    ? undefined
    : renewalProfileReturn(location.state, origin ?? undefined);
  const profileUrl = profileReturn?.to ?? (origin ? customerPoliciesUrl(origin) : undefined);
  return (
    <div className="customer-modern policy-modern policy-entry">
      <PageHeader
        title={policyId ? 'Poliçeyi düzenle' : 'Yeni poliçe'}
        action={
          location.state?.pickedForPolicy && !policyId ? (
            <BackLink to="/policies/new">Müşteriyi değiştir</BackLink>
          ) : (
            <BackLink
              to={
                policyId
                  ? `/policies/${encodeURIComponent(policyId)}`
                  : (renewalReturn?.to ?? profileUrl ?? '/policies')
              }
              state={policyId ? location.state : (renewalReturn?.state ?? profileReturn?.state)}
            >
              {policyId
                ? 'Poliçeye dön'
                : renewalReturn
                  ? 'Yenilemeye dön'
                  : profileUrl
                    ? new URLSearchParams(profileUrl.split('?')[1]).get('section') === 'policies'
                      ? 'Müşterinin poliçelerine dön'
                      : 'Müşteri kartına dön'
                    : 'Poliçe listesine dön'}
            </BackLink>
          )
        }
      />
      {!(policyId ? access.update : access.create) ? (
        <p role="alert">
          {policyId ? 'Bu poliçeyi düzenleme yetkiniz yok.' : 'Poliçe oluşturma yetkiniz yok.'}
        </p>
      ) : policyId ? (
        <EditPolicy key={policyId} id={policyId} />
      ) : (
        <NewPolicy key={origin ?? 'no-origin'} origin={origin} />
      )}
    </div>
  );
}
