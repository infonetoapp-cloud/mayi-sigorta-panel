import { TrialHint } from '../../components/TrialHint';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';

import { Link, useLocation, useNavigate } from 'react-router';
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  IdCard,
  Plus,
  Search,
  SlidersHorizontal,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { AddPhone } from './CustomerCallFact';
import { useCan } from '../../access';
import { phoneProblem } from '../../../shared/phone';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card } from '../../components/ui/card';
import { RecordStatus } from '../../components/ui/record-status';
import { SensitiveSearchPanel } from '../../components/SensitiveSearchPanel';
import { useCustomerResource } from './customer-resource';
import { CoverageBrief, telHref } from './CustomerCoverage';
import { policyDate } from '../policies/policy-display';
import { useCustomerListContext, type CustomerListFilters } from './customer-list-context';
import { CustomerReferenceField } from './CustomerReferenceField';
import { CustomerOccupationField, isListedOccupation } from './CustomerOccupationField';
import { customerListReadSchema } from './customer-read-schemas';
import { MAX_CUSTOMER_AGE_FILTER } from '../../../shared/customer-profile';

const ageGroups = [
  ['0', '17'],
  ['18', '24'],
  ['25', '34'],
  ['35', '44'],
  ['45', '54'],
  ['55', '64'],
  ['65', ''],
] as const;
const defaultFilter: CustomerListFilters = {
  search: '',
  type: 'ALL',
  reference: '',
  referenceMembershipId: '',
  occupation: '',
  age: { mode: '', min: '', max: '' },
};

function listUrl(filter: CustomerListFilters, cursor?: string | null) {
  const params = new URLSearchParams({ limit: '20', include: 'coverage' });
  if (filter.search) params.set('search', filter.search);
  if (filter.type !== 'ALL') params.set('type', filter.type);
  if (filter.referenceMembershipId)
    params.set('referenceMembershipId', filter.referenceMembershipId);
  else if (filter.reference) params.set('reference', filter.reference);
  if (filter.occupation)
    params.set(
      isListedOccupation(filter.occupation) ? 'occupation' : 'occupationSearch',
      filter.occupation,
    );
  if (filter.age.min) params.set('ageMin', filter.age.min);
  const ageMax = filter.age.mode === 'exact' ? filter.age.min : filter.age.max;
  if (ageMax) params.set('ageMax', ageMax);
  if (cursor) params.set('cursor', cursor);
  return `/api/customers?${params}`;
}

/** Y3: Sunucu en az 2 karakterlik bir kelime ister; daha kısa yazı listeyi süzmez ve istek göndermez. */
function searchable(value: string) {
  const trimmed = value.trim();
  return /[\p{L}\p{N}]{2}/u.test(trimmed) ? trimmed : '';
}

export default function CustomerListPage() {
  const memory = useCustomerListContext();
  const route = useLocation();
  const canUpdate = useCan('customer.update');
  const canCreate = useCan('customer.create');
  const navigate = useNavigate();
  const from: unknown = route.state?.listPositionKey;
  const saved =
    memory?.entries.get(route.key) ??
    (typeof from === 'string' ? memory?.entries.get(from) : undefined) ??
    memory?.current;
  const [search, setSearch] = useState(saved?.search ?? '');
  const [type, setType] = useState(saved?.type ?? 'ALL');
  const [reference, setReference] = useState(saved?.reference ?? '');
  const [referenceMembershipId, setReferenceMembershipId] = useState(
    saved?.referenceMembershipId ?? '',
  );
  const [occupation, setOccupation] = useState(saved?.occupation ?? '');
  const [age, setAge] = useState(saved?.age ?? defaultFilter.age);
  const [filter, setFilter] = useState(saved?.filter ?? defaultFilter);
  const searchInput = useRef<HTMLInputElement>(null);
  const [filtersReset, setFiltersReset] = useState(0);
  const [identityOpen, setIdentityOpen] = useState(false);
  const identityTrigger = useRef<HTMLButtonElement>(null);
  const requested = useMemo(
    () => ({
      search: searchable(search),
      type,
      reference: reference.trim(),
      referenceMembershipId,
      occupation: occupation.trim(),
      age,
    }),
    [age, occupation, reference, referenceMembershipId, search, type],
  );
  const ageError = [age.min, age.max].some((value) => value && !/^\d{1,4}$/.test(value))
    ? 'Yaşı sıfır veya pozitif tam sayı olarak girin.'
    : age.min && age.max && Number(age.min) > Number(age.max)
      ? 'En küçük yaş en büyük yaştan fazla olamaz.'
      : '';
  const [cursors, setCursors] = useState<Array<string | null>>(saved?.cursors ?? [null]);
  const pending = listUrl(requested) !== listUrl(filter);
  const applyFilter = useCallback((next: typeof defaultFilter) => {
    setCursors([null]);
    setFilter(next);
  }, []);
  useEffect(() => {
    if (!pending || ageError) return;
    const timer = setTimeout(() => applyFilter(requested), 300);
    return () => clearTimeout(timer);
  }, [ageError, applyFilter, pending, requested]);
  useEffect(() => {
    if (memory)
      memory.current = {
        search,
        type,
        reference,
        referenceMembershipId,
        occupation,
        age,
        filter,
        cursors,
      };
  }, [memory, search, type, reference, referenceMembershipId, occupation, age, filter, cursors]);
  const url = listUrl(filter, cursors.at(-1));
  const resource = useCustomerResource(pending && !ageError ? null : url, customerListReadSchema);
  const { data, error, reload } = resource;
  const loading = (pending && !ageError) || resource.loading;
  const { page, tableRegion, advanced, listPositionKey, rememberPosition } = useListReturn(
    !!data,
    url,
  );
  function rememberList(event: MouseEvent<HTMLElement>) {
    if (!rememberPosition(event) || !memory) return;
    memory.entries.set(listPositionKey, {
      search,
      type,
      reference,
      referenceMembershipId,
      occupation,
      age,
      filter,
      cursors,
    });
    if (memory.entries.size > 10) memory.entries.delete(memory.entries.keys().next().value!);
  }
  const activeFilterCount =
    Number(type !== 'ALL') +
    Number(!!(reference || referenceMembershipId)) +
    Number(!!occupation.trim()) +
    Number(!!(age.min || age.max));
  return (
    <div className="customer-modern customer-list-page" ref={page}>
      <PageHeader
        title="Müşteriler"
        action={
          canCreate && (
            <Button asChild>
              <Link to="/customers/new">
                <Plus aria-hidden="true" />
                Yeni Müşteri
              </Link>
            </Button>
          )
        }
      />
      <Card className="customer-list-card">
        <div role="search" aria-label="Müşteri araması">
          <form
            className="customer-list-toolbar"
            onSubmit={(event) => {
              event.preventDefault();
              if (ageError) return;
              if (pending) applyFilter(requested);
              else if (cursors.length > 1) setCursors([null]);
              else reload();
            }}
            aria-label="Müşteri filtreleri"
          >
            <button type="submit" hidden>
              Aramayı uygula
            </button>
            <div className="customer-search">
              <label htmlFor="customer-search">Müşteri ara</label>
              <div className="customer-search-input">
                <Search size={18} aria-hidden="true" />
                <Input
                  id="customer-search"
                  ref={searchInput}
                  type="search"
                  autoComplete="off"
                  enterKeyHint="search"
                  placeholder="Ad, telefon, plaka veya poliçe no"
                  maxLength={200}
                  value={search}
                  aria-describedby={
                    search.trim() && !searchable(search) ? 'customer-search-hint' : undefined
                  }
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              {search.trim() && !searchable(search) && (
                <p id="customer-search-hint" className="customer-search-hint">
                  Aramak için en az 2 harf veya rakam yazın.
                </p>
              )}
            </div>
            <div className="customer-list-filter-row">
              <details className="customer-list-filters directory-filter" ref={advanced}>
                <summary>
                  <SlidersHorizontal aria-hidden="true" /> Filtreler
                  {activeFilterCount > 0 && (
                    <RecordStatus tone="info">
                      {activeFilterCount}
                      <span className="sr-only"> etkin</span>
                    </RecordStatus>
                  )}
                </summary>
                <div className="customer-list-filter-fields directory-filter-fields">
                  <div>
                    <label htmlFor="customer-type">Müşteri türü</label>
                    <select
                      id="customer-type"
                      value={type}
                      onChange={(event) => setType(event.target.value)}
                    >
                      <option value="ALL">Tüm müşteriler</option>
                      <option value="INDIVIDUAL">Bireysel</option>
                      <option value="COMPANY">Kurumsal</option>
                    </select>
                  </div>
                  <CustomerReferenceField
                    key={'reference-' + filtersReset}
                    filtering
                    membershipId={referenceMembershipId}
                    name={reference}
                    onChange={(id, name) => {
                      setReferenceMembershipId(id);
                      setReference(name);
                    }}
                  />
                  <CustomerOccupationField
                    key={'occupation-' + filtersReset}
                    filtering
                    value={occupation}
                    onChange={setOccupation}
                  />
                  <div>
                    <label htmlFor="customer-age-mode">Yaş</label>
                    <select
                      id="customer-age-mode"
                      value={age.mode}
                      onChange={(event) => {
                        const mode = event.target.value;
                        const group = ageGroups.find(([min]) => min === mode);
                        setAge({ mode, min: group?.[0] ?? '', max: group?.[1] ?? '' });
                      }}
                    >
                      <option value="">Tüm yaşlar</option>
                      {ageGroups.map(([min, max]) => (
                        <option key={min} value={min}>
                          {max ? `${min}–${max}` : `${min}+`}
                        </option>
                      ))}
                      <option value="exact">Tam yaş</option>
                      <option value="range">Özel yaş aralığı</option>
                    </select>
                    {(age.mode === 'exact' || age.mode === 'range') && (
                      <div className="customer-age-bounds">
                        <label>
                          {age.mode === 'exact' ? 'Tam yaş' : 'En küçük yaş'}
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={MAX_CUSTOMER_AGE_FILTER}
                            value={age.min}
                            aria-invalid={!!ageError}
                            onChange={(event) => setAge({ ...age, min: event.target.value })}
                          />
                        </label>
                        {age.mode === 'range' && (
                          <label>
                            En büyük yaş
                            <Input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={MAX_CUSTOMER_AGE_FILTER}
                              value={age.max}
                              aria-invalid={!!ageError}
                              onChange={(event) => setAge({ ...age, max: event.target.value })}
                            />
                          </label>
                        )}
                      </div>
                    )}
                    {ageError && <p role="alert">{ageError}</p>}
                  </div>
                </div>
              </details>
              <div className="customer-list-filter-actions">
                <Button
                  type="button"
                  variant="outline"
                  ref={identityTrigger}
                  className="customer-identity-search-trigger"
                  aria-expanded={identityOpen}
                  aria-haspopup="dialog"
                  aria-label="Kimlik numarasıyla ara"
                  data-list-return-target="identity-search"
                  onClick={(event) => {
                    rememberList(event);
                    setIdentityOpen(true);
                  }}
                >
                  <IdCard aria-hidden="true" /> Kimlikle ara
                </Button>
              </div>
            </div>
            {(search || activeFilterCount > 0 || age.mode) && (
              <Button
                type="button"
                variant="ghost"
                className="customer-clear-search"
                aria-label="Temizle"
                onClick={() => {
                  setSearch('');
                  setType('ALL');
                  setReference('');
                  setReferenceMembershipId('');
                  setOccupation('');
                  setAge(defaultFilter.age);
                  setFiltersReset((value) => value + 1);
                  applyFilter(defaultFilter);
                  searchInput.current?.focus();
                }}
              >
                <X aria-hidden="true" /> <span>Temizle</span>
              </Button>
            )}
          </form>
        </div>
        {identityOpen && (
          <SensitiveSearchPanel
            onSelectCustomer={(id) => {
              void navigate(`/customers/${encodeURIComponent(id)}`, { state: { listPositionKey } });
            }}
            onClose={() => {
              setIdentityOpen(false);
              requestAnimationFrame(() => identityTrigger.current?.focus());
            }}
          />
        )}
        <div>
          {loading && (
            <div role="status" className="customer-state">
              {pending ? 'Arama güncelleniyor…' : 'Müşteriler yükleniyor…'}
            </div>
          )}
          {error && (
            <div role="alert" className="customer-state">
              <h2>{error.status === 403 ? 'Erişim izni gerekli' : 'Müşteriler yüklenemedi'}</h2>
              <p>{error.message}</p>
              {[400, 409].includes(error.status) && (
                <Button variant="outline" onClick={() => setCursors([null])}>
                  İlk müşteri sayfasını yükle
                </Button>
              )}
              {error.status !== 403 &&
                error.status !== 401 &&
                ![400, 409].includes(error.status) && (
                  <Button variant="outline" onClick={reload}>
                    Yeniden dene
                  </Button>
                )}
            </div>
          )}
          {data && !data.items.length && (
            <div className="customer-state">
              <Users aria-hidden="true" />
              <h2>Müşteri bulunamadı</h2>
              {canCreate &&
              memory &&
              !pending &&
              !activeFilterCount &&
              cursors.length === 1 &&
              filter.search &&
              filter.search.length <= 50 &&
              /\d/.test(filter.search) &&
              !phoneProblem(filter.search) ? (
                <Button asChild>
                  <Link
                    to="/customers/new"
                    onClick={rememberList}
                    data-list-return-target="create-from-phone"
                    state={{ phoneFromSearchKey: listPositionKey }}
                  >
                    <Plus aria-hidden="true" />
                    Bu numarayla müşteri ekle
                  </Link>
                </Button>
              ) : (
                <p>Adı veya telefonu kontrol edin. Varsa filtreleri temizleyip tekrar deneyin.</p>
              )}
            </div>
          )}
          {data && !!data.items.length && (
            <div ref={tableRegion} className="customer-results">
              <p className="customer-list-result-count" role="status">
                Bu sayfada {data.items.length} müşteri
              </p>
              <table className="customer-table customer-table-with-coverage" role="table">
                <caption className="sr-only">
                  Müşteri listesi — yalnız erişiminiz olan kayıtlar
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Müşteri</th>
                    <th scope="col">İletişim</th>
                    <th scope="col">En yakın vade</th>
                    <th scope="col">Sigortalar</th>
                    <th scope="col">Referans kişi</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {data.items.map((customer) => {
                    const tel = customer.phone ? telHref(customer.phone) : null;
                    const expiry = customer.coverage?.available
                      ? customer.coverage.nearestExpiry?.endDate
                      : undefined;
                    return (
                      <tr key={customer.id} role="row">
                        <th scope="row" role="rowheader" className="customer-list-name">
                          <Link
                            className="customer-name"
                            to={`/customers/${encodeURIComponent(customer.id)}`}
                            state={{ listPositionKey }}
                            data-list-return-target={customer.id + ':name'}
                            onClick={rememberList}
                          >
                            <span
                              className="customer-record-icon"
                              aria-hidden="true"
                              title={customer.type === 'COMPANY' ? 'Kurumsal' : 'Bireysel'}
                            >
                              {customer.type === 'COMPANY' ? (
                                <Building2 size={16} />
                              ) : (
                                <UserRound size={16} />
                              )}
                            </span>
                            {customer.displayName}
                          </Link>
                          <span className="sr-only">
                            {customer.type === 'COMPANY' ? ', Kurumsal' : ', Bireysel'}
                          </span>
                          <TrialHint name={customer.displayName} />
                          {customer.archivedAt && (
                            <RecordStatus tone="neutral">İşleme kapalı</RecordStatus>
                          )}
                        </th>
                        <td role="cell" data-label="İletişim" className="customer-row-contact">
                          {customer.phone ? (
                            tel ? (
                              <a className="customer-row-phone" href={tel}>
                                {customer.phone}
                              </a>
                            ) : (
                              <span className="customer-row-phone">{customer.phone}</span>
                            )
                          ) : canUpdate && !customer.archivedAt ? (
                            <>
                              {customer.email && (
                                <span className="customer-row-secondary">{customer.email}</span>
                              )}
                              <AddPhone
                                customerId={customer.id}
                                onAdded={() => resource.revalidate()}
                              />
                            </>
                          ) : customer.email ? (
                            <span className="customer-row-secondary">{customer.email}</span>
                          ) : (
                            <span className="customer-row-secondary">Telefon: —</span>
                          )}
                        </td>
                        <td role="cell" data-label="En yakın vade" className="customer-row-expiry">
                          {expiry ? (
                            <time dateTime={expiry}>{policyDate(expiry)}</time>
                          ) : (
                            <span className="customer-row-secondary" aria-label="Vade yok">
                              —
                            </span>
                          )}
                        </td>
                        <td role="cell" data-label="Sigortalar" className="coverage-cell">
                          <CoverageBrief summary={customer.coverage} withExpiry={false} />
                        </td>
                        <td
                          role="cell"
                          data-label="Referans kişi"
                          className="customer-row-reference"
                        >
                          {customer.referenceName || (
                            <span className="customer-row-secondary" aria-label="Referans kişi yok">
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {(cursors.length > 1 || data?.hasMore) && (
            <nav className="customer-list-pagination" aria-label="Müşteri listesi sayfaları">
              <Button
                variant="outline"
                size="icon"
                aria-label="Önceki sayfa"
                title="Önceki sayfa"
                disabled={loading || cursors.length === 1}
                onClick={() => setCursors((previous) => previous.slice(0, -1))}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="customer-page-number">{cursors.length}. sayfa</span>
              <Button
                variant="outline"
                size="icon"
                aria-label="Sonraki sayfa"
                title="Sonraki sayfa"
                disabled={loading || !data?.hasMore || !data.nextCursor}
                onClick={() => {
                  if (data?.nextCursor) setCursors((previous) => [...previous, data.nextCursor]);
                }}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </nav>
          )}
        </div>
      </Card>
    </div>
  );
}
