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
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card } from '../../components/ui/card';
import { RecordStatus } from '../../components/ui/record-status';
import { SensitiveSearchPanel } from '../../components/SensitiveSearchPanel';
import { useCustomerResource } from './customer-resource';
import { CoverageBrief } from './CustomerCoverage';
import { useCustomerListContext } from './customer-list-context';
import { CustomerReferenceField } from './CustomerReferenceField';
import { customerListReadSchema } from './customer-read-schemas';

const defaultFilter = { search: '', type: 'ALL', reference: '', referenceMembershipId: '' };

function listUrl(
  filter: { search: string; type: string; reference: string; referenceMembershipId: string },
  cursor?: string | null,
) {
  const params = new URLSearchParams({ limit: '20', include: 'coverage' });
  if (filter.search) params.set('search', filter.search);
  if (filter.type !== 'ALL') params.set('type', filter.type);
  if (filter.referenceMembershipId)
    params.set('referenceMembershipId', filter.referenceMembershipId);
  else if (filter.reference) params.set('reference', filter.reference);
  if (cursor) params.set('cursor', cursor);
  return `/api/customers?${params}`;
}

export default function CustomerListPage() {
  const memory = useCustomerListContext();
  const route = useLocation();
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
  const [filter, setFilter] = useState(saved?.filter ?? defaultFilter);
  const searchInput = useRef<HTMLInputElement>(null);
  const [referenceReset, setReferenceReset] = useState(0);
  const [identityOpen, setIdentityOpen] = useState(false);
  const identityTrigger = useRef<HTMLButtonElement>(null);
  const requested = useMemo(
    () => ({ search: search.trim(), type, reference: reference.trim(), referenceMembershipId }),
    [reference, referenceMembershipId, search, type],
  );
  const [cursors, setCursors] = useState<Array<string | null>>(saved?.cursors ?? [null]);
  const pending = listUrl(requested) !== listUrl(filter);
  const applyFilter = useCallback((next: typeof defaultFilter) => {
    setCursors([null]);
    setFilter(next);
  }, []);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => applyFilter(requested), 300);
    return () => clearTimeout(timer);
  }, [applyFilter, pending, requested]);
  useEffect(() => {
    if (memory)
      memory.current = {
        search,
        type,
        reference,
        referenceMembershipId,
        filter,
        cursors,
      };
  }, [memory, search, type, reference, referenceMembershipId, filter, cursors]);
  const url = listUrl(filter, cursors.at(-1));
  const resource = useCustomerResource(pending ? null : url, customerListReadSchema);
  const { data, error, reload } = resource;
  const loading = pending || resource.loading;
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
      filter,
      cursors,
    });
    if (memory.entries.size > 10) memory.entries.delete(memory.entries.keys().next().value!);
  }
  const activeFilterCount = Number(type !== 'ALL') + Number(!!(reference || referenceMembershipId));
  return (
    <div className="customer-modern customer-list-page" ref={page}>
      <PageHeader
        title="Müşteriler"
        action={
          <Button asChild>
            <Link to="/customers/new">
              <Plus aria-hidden="true" />
              Yeni Müşteri
            </Link>
          </Button>
        }
      />
      <Card className="customer-list-card">
        <div role="search" aria-label="Müşteri araması">
          <form
            className="customer-list-toolbar"
            onSubmit={(event) => {
              event.preventDefault();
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
                  placeholder="Ad, unvan, telefon"
                  maxLength={200}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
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
                    key={referenceReset}
                    filtering
                    membershipId={referenceMembershipId}
                    name={reference}
                    onChange={(id, name) => {
                      setReferenceMembershipId(id);
                      setReference(name);
                    }}
                  />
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
            {(search || type !== 'ALL' || reference || referenceMembershipId) && (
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
                  setReferenceReset((value) => value + 1);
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
              <p>
                Arama ve tür seçimini değiştirebilir veya yetkiniz varsa yeni müşteri
                oluşturabilirsiniz.
              </p>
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
                    <th scope="col">Tür</th>
                    <th scope="col">Referans kişi</th>
                    <th scope="col">Sigortalar</th>
                    <th scope="col">İletişim</th>
                    <th scope="col">Durum</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {data.items.map((customer) => (
                    <tr key={customer.id} role="row">
                      <th scope="row" role="rowheader" className="customer-list-name">
                        <Link
                          className="customer-name"
                          to={`/customers/${encodeURIComponent(customer.id)}`}
                          state={{ listPositionKey }}
                          data-list-return-target={customer.id + ':name'}
                          onClick={rememberList}
                        >
                          <span className="customer-record-icon" aria-hidden="true">
                            {customer.type === 'COMPANY' ? (
                              <Building2 size={18} />
                            ) : (
                              <UserRound size={18} />
                            )}
                          </span>
                          {customer.displayName}
                        </Link>
                      </th>
                      <td role="cell" data-label="Tür" className="customer-row-type">
                        {customer.type === 'COMPANY' ? 'Kurumsal' : 'Bireysel'}
                      </td>
                      <td role="cell" data-label="Referans kişi" className="customer-row-reference">
                        {customer.referenceName || (
                          <span className="customer-row-secondary">Belirtilmedi</span>
                        )}
                      </td>
                      <td role="cell" data-label="Sigortalar" className="coverage-cell">
                        <CoverageBrief summary={customer.coverage} />
                      </td>
                      <td role="cell" data-label="İletişim">
                        {customer.phone && (
                          <span className="customer-contact-line customer-row-phone">
                            {customer.phone}
                          </span>
                        )}
                        {customer.email && (
                          <span className="customer-contact-line customer-row-secondary">
                            {customer.email}
                          </span>
                        )}
                        {!customer.phone && !customer.email && (
                          <span className="customer-row-secondary">İletişim bilgisi yok</span>
                        )}
                      </td>
                      <td role="cell" data-label="Durum">
                        <RecordStatus
                          className={customer.archivedAt ? undefined : 'customer-row-active'}
                          tone={customer.archivedAt ? 'neutral' : 'success'}
                        >
                          {customer.archivedAt ? 'İşleme kapalı' : 'Aktif'}
                        </RecordStatus>
                      </td>
                    </tr>
                  ))}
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
