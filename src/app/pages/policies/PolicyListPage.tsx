import { TrialHint } from '../../components/TrialHint';
import { VehicleBranchSetup } from './VehicleBranchSetup';
import { PolicyCancelLink } from './PolicyCancelLink';
import { usePolicyAccess } from './use-policy-access';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { vehicleIssueLabels } from '../../../shared/vehicle-review';
import { istanbulToday } from '../../../shared/customer-profile';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/layout/PageContainer';
import { RecordPagination } from '../../components/layout/OperationalNavigation';
import { useListReturn } from '../../components/layout/use-list-return';
import { scrollWorkspace } from '../../components/layout/workspace-scroll';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card } from '../../components/ui/card';
import { useCustomerResource } from '../customers/customer-resource';
import { policyListReadSchema } from './policy-read-schemas';
import {
  storedPolicyDate,
  policyMoney,
  policyStatusLabel,
  PolicyPeriodBadge,
  PolicyReadNotice,
} from './policy-display';

const defaultFilters = {
  searchMode: 'any',
  endFrom: '',
  endTo: '',
  sort: 'end_date_asc',
};
const views = [
  ['ACTIVE', 'Yürürlükte', 'Yürürlükteki poliçeler'],
  ['EXPIRED', 'Süresi dolan', 'Süresi dolmuş poliçeler'],
  ['VEHICLE_REVIEW', 'Araç kontrolü', 'Araç kontrolü'],
  ['CANCELLED', 'İptal', 'İptal edilenler'],
  ['VOIDED', 'Geçersiz', 'Geçersiz kayıtlar'],
  ['ALL', 'Tümü', 'Tümü'],
] as const;

function filters(params: URLSearchParams) {
  return {
    search: params.get('search') ?? '',
    status: params.get('status') ?? 'ACTIVE',
    advanced: {
      // Existing links with a search and no mode use the API's exact match.
      searchMode: params.get('searchMode') ?? (params.has('search') ? 'exact' : 'any'),
      endFrom: params.get('endFrom') ?? '',
      endTo: params.get('endTo') ?? '',
      sort: params.get('sort') ?? defaultFilters.sort,
    },
  };
}
function requestUrl(applied: ReturnType<typeof filters>, cursor: string | null) {
  const query = new URLSearchParams({ pageSize: '20', includeLabels: 'true' });
  if (applied.search) {
    query.set('search', applied.search);
    query.set('searchMode', applied.advanced.searchMode);
  }
  // Yürürlükte = active and not yet ended; Süresi dolan = active record whose term has ended.
  const today = istanbulToday();
  const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000)
    .toISOString()
    .slice(0, 10);
  let { endFrom, endTo } = applied.advanced;
  if (applied.status === 'ACTIVE' && (!endFrom || endFrom < today)) endFrom = today;
  if (applied.status === 'EXPIRED' && (!endTo || endTo > yesterday)) endTo = yesterday;
  if (applied.status === 'VEHICLE_REVIEW') query.set('vehicleReview', 'required');
  else if (applied.status !== 'ALL')
    query.set('status', applied.status === 'EXPIRED' ? 'ACTIVE' : applied.status);
  if (endFrom) query.set('endFrom', endFrom);
  if (endTo) query.set('endTo', endTo);
  query.set('sort', applied.advanced.sort);
  if (cursor) query.set('cursor', cursor);
  return `/api/policies?${query}`;
}
function filterParams({ search, status, advanced }: ReturnType<typeof filters>) {
  const next = new URLSearchParams();
  if (search) next.set('search', search);
  if (search || advanced.searchMode !== defaultFilters.searchMode)
    next.set('searchMode', advanced.searchMode);
  if (status !== 'ACTIVE') next.set('status', status);
  if (advanced.endFrom) next.set('endFrom', advanced.endFrom);
  if (advanced.endTo) next.set('endTo', advanced.endTo);
  if (advanced.sort !== defaultFilters.sort) next.set('sort', advanced.sort);
  return next;
}

export default function PolicyListPage() {
  const access = usePolicyAccess();
  const [params, setParams] = useSearchParams();
  const applied = useMemo(() => filters(params), [params]);
  const { search: appliedSearch, status, advanced: appliedFilters } = applied;
  const { searchMode, endFrom, endTo, sort } = appliedFilters;
  const [search, setSearch] = useState(appliedSearch);
  const [draft, setDraft] = useState(appliedFilters);
  const [validation, setValidation] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => setSearch(appliedSearch), [appliedSearch]);
  useEffect(() => {
    setDraft({ searchMode, endFrom, endTo, sort });
    setValidation('');
  }, [searchMode, endFrom, endTo, sort]);

  const searchTerm = search.trim();
  const invalidSearch = !!searchTerm && !/[\p{L}\p{N}]/u.test(searchTerm.normalize('NFKC'));
  const pending = searchTerm !== appliedSearch;
  useEffect(() => {
    if (!pending || invalidSearch) return;
    const timer = setTimeout(() => {
      setParams(filterParams({ ...applied, search: searchTerm }), { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [applied, invalidSearch, pending, searchTerm, setParams]);

  const cursor = params.get('cursor');
  const resource = useCustomerResource(
    pending || invalidSearch ? null : requestUrl(applied, cursor),
    policyListReadSchema,
  );
  const { page, tableRegion, advanced, rememberPosition, listUrl, listPositionKey } = useListReturn(
    !!resource.data,
    undefined,
    undefined,
    undefined,
    status === 'VEHICLE_REVIEW',
  );
  const filterKeys = Object.keys(defaultFilters) as (keyof typeof defaultFilters)[];
  const activeFilterCount = filterKeys.filter(
    (key) => appliedFilters[key] !== defaultFilters[key],
  ).length;
  const hasDraftChanges = filterKeys.some((key) => draft[key] !== appliedFilters[key]);
  function searchNow(event: FormEvent) {
    event.preventDefault();
    if (invalidSearch) return;
    if (pending || cursor) setParams(filterParams({ ...applied, search: searchTerm }));
    else resource.reload();
  }
  function selectView(nextStatus: string) {
    if (invalidSearch || (nextStatus === status && !cursor && !pending)) return;
    setParams(filterParams({ ...applied, search: searchTerm, status: nextStatus }));
  }
  function applyFilters(event: FormEvent) {
    event.preventDefault();
    if (invalidSearch) return;
    if (draft.endFrom && draft.endTo && draft.endFrom > draft.endTo) {
      setValidation('İlk vade, son vadeden sonra olamaz.');
      return;
    }
    setValidation('');
    setParams(filterParams({ ...applied, search: searchTerm, advanced: draft }));
  }
  function goToPage(nextCursor?: string) {
    const next = new URLSearchParams(params);
    if (nextCursor) next.set('cursor', nextCursor);
    else next.delete('cursor');
    setParams(next);
    page.current?.querySelector<HTMLElement>('[data-page-title]')?.focus({ preventScroll: true });
    scrollWorkspace(0);
  }

  return (
    <div className="customer-modern policy-modern policy-list-page" ref={page}>
      <PageHeader
        title="Poliçeler"
        action={
          access.create && (
            <Button asChild>
              <Link to="/policies/new">
                <Plus aria-hidden="true" /> Yeni poliçe
              </Link>
            </Button>
          )
        }
      />

      <Card className="policy-list-toolbar">
        <form role="search" aria-label="Poliçe araması" onSubmit={searchNow}>
          <button type="submit" hidden>
            Aramayı uygula
          </button>
          <label htmlFor="policy-search">Poliçe ara</label>
          <div className="customer-search-input">
            <Search size={18} aria-hidden="true" />
            <Input
              id="policy-search"
              ref={searchInput}
              type="search"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              placeholder={
                searchMode === 'any' ? 'Ad, telefon, plaka veya poliçe no' : 'Poliçe numarası'
              }
              maxLength={100}
              value={search}
              aria-invalid={invalidSearch}
              aria-describedby={invalidSearch ? 'policy-search-error' : undefined}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </form>
        {invalidSearch && (
          <p id="policy-search-error" role="alert">
            Poliçe numarasından en az bir harf veya rakam girin.
          </p>
        )}

        <div role="group" aria-label="Poliçe görünümü" className="policy-list-views">
          {views.map(([value, label, name]) => (
            <Button
              key={value}
              variant="ghost"
              aria-label={name}
              aria-pressed={status === value}
              disabled={invalidSearch}
              onClick={() => selectView(value)}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="policy-filter-row">
          <details className="policy-advanced-filters directory-filter" ref={advanced}>
            <summary>
              <SlidersHorizontal aria-hidden="true" /> <span>Filtreler</span>
              {activeFilterCount > 0 && (
                <span className="record-status">{activeFilterCount} etkin</span>
              )}
            </summary>
            <form
              aria-label="Poliçe filtreleri"
              className="policy-filter-form directory-filter-fields"
              onSubmit={applyFilters}
            >
              <div>
                <label htmlFor="policy-searchMode">Eşleştirme</label>
                <select
                  id="policy-searchMode"
                  value={draft.searchMode}
                  onChange={(event) => setDraft({ ...draft, searchMode: event.target.value })}
                >
                  <option value="any">Tüm alanlar</option>
                  <option value="prefix">Numara başlangıcı</option>
                  <option value="exact">Tam numara</option>
                </select>
              </div>
              <div>
                <label htmlFor="policy-sort">Sıralama</label>
                <select
                  id="policy-sort"
                  value={draft.sort}
                  onChange={(event) => setDraft({ ...draft, sort: event.target.value })}
                >
                  <option value="end_date_asc">En yakın vade</option>
                  <option value="end_date_desc">En uzak vade</option>
                  <option value="created_at_desc">En yeni kayıt</option>
                </select>
              </div>
              {(['endFrom', 'endTo'] as const).map((key) => (
                <div key={key}>
                  <label htmlFor={`policy-${key}`}>
                    {key === 'endFrom' ? 'İlk vade' : 'Son vade'}
                  </label>
                  <Input
                    id={`policy-${key}`}
                    type="date"
                    value={draft[key]}
                    onChange={(event) => {
                      setDraft({ ...draft, [key]: event.target.value });
                      setValidation('');
                    }}
                  />
                </div>
              ))}
              {validation && <p role="alert">{validation}</p>}
              <Button type="submit" variant="outline" disabled={invalidSearch}>
                Filtreleri uygula
              </Button>
            </form>
          </details>

          {(search || status !== 'ACTIVE' || activeFilterCount > 0 || hasDraftChanges) && (
            <Button
              variant="ghost"
              onClick={() => {
                setSearch('');
                setDraft(defaultFilters);
                setValidation('');
                setParams(new URLSearchParams());
                searchInput.current?.focus();
              }}
            >
              Temizle
            </Button>
          )}
        </div>
      </Card>

      {pending && !invalidSearch && (
        <p role="status" className="customer-state">
          Poliçeler aranıyor…
        </p>
      )}
      {status === 'VEHICLE_REVIEW' && (
        <>
          <VehicleBranchSetup onRefresh={() => (cursor ? goToPage() : resource.reload())} />
          <p className="vehicle-review-help">
            Bağlantısı eksik, araç bilgisi değişmiş veya aracı pasif olan poliçeler. Süresi dolanlar
            da dahildir. Dönem bilgilerini poliçeyle karşılaştırın.
          </p>
        </>
      )}
      <PolicyReadNotice {...resource} />
      {resource.error?.status === 400 && cursor && (
        <Button variant="outline" onClick={() => goToPage()}>
          İlk sayfaya dön
        </Button>
      )}
      {resource.data && !resource.data.items.length && (
        <div className="customer-state policy-list-empty">
          <h2>
            {status === 'VEHICLE_REVIEW'
              ? cursor
                ? 'Bu sayfada kontrol edilecek poliçe kalmadı'
                : 'Seçili filtrelerde kontrole açık branşlardan kayıt bulunamadı'
              : 'Poliçe bulunamadı'}
          </h2>
          <p>
            Aranan görünüm{' '}
            <strong>{views.find(([value]) => value === status)?.[2] ?? 'Seçili filtreler'}</strong>.
          </p>
          {status === 'ACTIVE' && appliedSearch && (
            <Button variant="outline" onClick={() => selectView('CANCELLED')}>
              İptal edilenlerde ara
            </Button>
          )}
        </div>
      )}
      {resource.data && !!resource.data.items.length && (
        <div
          className="policy-directory-region"
          ref={tableRegion}
          role="region"
          aria-label="Poliçe listesi"
          tabIndex={0}
        >
          <p className="sr-only" role="status">
            Bu sayfada {resource.data.items.length} poliçe
          </p>
          <table className="policy-directory-table" role="table">
            <caption className="sr-only">Poliçeler</caption>
            <thead>
              <tr>
                <th scope="col">Poliçe no</th>
                <th scope="col">Müşteri / Unvan</th>
                <th scope="col">Ürün ve sigortacı</th>
                <th scope="col">Vade</th>
                <th scope="col" className="policy-list-premium">
                  Brüt prim
                </th>
                <th scope="col">{status === 'VEHICLE_REVIEW' ? 'Araç bağlantısı' : 'Durum'}</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {resource.data.items.map((policy) => (
                <tr key={policy.id} role="row">
                  <th scope="row" role="rowheader" className="policy-row-number">
                    <Link
                      className="policy-number-link"
                      to={
                        `/policies/${encodeURIComponent(policy.id)}` +
                        (status === 'VEHICLE_REVIEW' ? '?section=vehicle' : '')
                      }
                      state={{ policyList: listUrl, listPositionKey }}
                      data-list-return-target={policy.id}
                      onClick={rememberPosition}
                    >
                      {policy.policyNumber} <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                    {policy.labels?.plate && <small>{policy.labels.plate}</small>}
                  </th>
                  <td role="cell" className="policy-row-customer">
                    <TrialHint
                      name={policy.labels?.customerDisplayName}
                      number={policy.policyNumber}
                    />
                    {policy.labels?.customerDisplayName ? (
                      <Link to={`/customers/${encodeURIComponent(policy.customerId)}`}>
                        {policy.labels.customerDisplayName}
                      </Link>
                    ) : (
                      <small>Müşteri bilgisi kullanılamıyor</small>
                    )}
                  </td>
                  <td role="cell" className="policy-row-product">
                    {policy.labels?.productName ?? 'Ürün bilgisi kullanılamıyor'}
                    <small>
                      {policy.labels?.branchName &&
                        policy.labels.branchName !== policy.labels.productName &&
                        policy.labels.branchName + ' · '}
                      <span>{policy.labels?.insurerName ?? 'Şirket bilgisi kullanılamıyor'}</span>
                    </small>
                  </td>
                  <td role="cell" className="policy-row-date" data-label="Vade">
                    <strong>{storedPolicyDate(policy.endDate)}</strong>
                    <small>Başlangıç {storedPolicyDate(policy.startDate)}</small>
                  </td>
                  <td role="cell" className="policy-list-premium" data-label="Brüt prim">
                    {policyMoney(policy.grossPremiumMinor, policy.currency)}
                  </td>
                  <td role="cell" className="policy-row-status">
                    {status !== 'VEHICLE_REVIEW' && <PolicyPeriodBadge policy={policy} />}
                    {policy.labels?.vehicleIssue && (
                      <Link
                        className="vehicle-review-link"
                        to={`/policies/${encodeURIComponent(policy.id)}?section=vehicle`}
                        state={{ policyList: listUrl, listPositionKey }}
                        data-list-return-target={policy.id + ':vehicle'}
                        onClick={rememberPosition}
                      >
                        {vehicleIssueLabels[policy.labels.vehicleIssue]}{' '}
                        <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    )}
                    {access.update && access.customer && status !== 'VEHICLE_REVIEW' && (
                      <PolicyCancelLink
                        policy={policy}
                        state={{ policyList: listUrl, listPositionKey }}
                        remember={rememberPosition}
                        target={policy.id}
                      />
                    )}
                    {policy.archivedAt && policy.status !== 'ACTIVE' && (
                      <small>{policyStatusLabel[policy.status]}</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resource.data && (
        <RecordPagination
          first={cursor ? () => goToPage() : undefined}
          next={resource.data.nextCursor ? () => goToPage(resource.data!.nextCursor!) : undefined}
        />
      )}
    </div>
  );
}
