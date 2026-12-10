import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, Link, useSearchParams } from 'react-router';
import { ArrowRight, CalendarDays, FileText, FolderOpen, Search, UserRound } from 'lucide-react';
import type { PolicyDto, SelectableCatalogsDto } from '../../../shared/types';
import { claimStatuses, type ClaimDetail } from '../../../shared/claims';
import { Button } from '../../components/ui/button';
import { RecordStatus } from '../../components/ui/record-status';
import { PageHeader } from '../../components/layout/PageContainer';
import { RecordPagination, ReturnToRecords } from '../../components/layout/OperationalNavigation';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { CustomerEditDialog } from '../../components/CustomerEditDialog';
import { BackLink } from '../../components/layout/BackLink';
import { customerManagementReturn } from '../customers/customer-history-navigation';
import { usePanelReturn } from '../../components/layout/use-panel-return';
import { useCustomerResource } from '../customers/customer-resource';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import type { TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { policyDate } from '../policies/policy-display';
import { ClaimEditor } from './ClaimEditor';
import { claimDetailFor, claimPageFor } from './claim-read-schemas';
import { policyDetailFor, policyListReadSchema } from '../policies/policy-read-schemas';
import { customerListReadSchema } from '../customers/customer-read-schemas';
function ClaimStatus({
  status,
  prominent,
}: {
  status: ClaimDetail['claim']['status'];
  prominent?: boolean;
}) {
  const tone = status === 'COMPLETED' ? 'success' : status === 'IN_PROGRESS' ? 'info' : 'waiting';
  return (
    <RecordStatus tone={tone} data-emphasis={prominent ? 'strong' : undefined}>
      {claimStatuses[status]}
    </RecordStatus>
  );
}
/** An open claim that nobody has touched for two weeks is easy to forget; say so next to its status. */
const STALE_CLAIM_DAYS = 14;
function ClaimIdle({
  status,
  updatedAt,
}: {
  status: ClaimDetail['claim']['status'];
  updatedAt: string;
}) {
  if (status === 'COMPLETED') return null;
  const days = Math.floor((Date.now() - Date.parse(updatedAt)) / 86_400_000);
  if (!(days >= STALE_CLAIM_DAYS)) return null;
  return <small className="claim-idle">{days} gündür hareket yok</small>;
}
function canStartClaim(
  policy: Pick<PolicyDto, 'customerId' | 'archivedAt' | 'status'>,
  customerId: string,
) {
  return (
    !policy.archivedAt &&
    policy.status !== 'VOIDED' &&
    (!customerId || policy.customerId === customerId)
  );
}
function ClaimCreate({
  policyId,
  customerId,
  onRisk,
  onDone,
  onClose,
  onChoosePolicy,
}: {
  policyId: string;
  customerId: string;
  onRisk: (r: TaskOperationRisk) => void;
  onDone: (d: ClaimDetail) => void;
  onClose: () => void;
  onChoosePolicy: () => void;
}) {
  const [selected, setSelected] = useState(policyId),
    [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    title = useRef<HTMLHeadingElement>(null);
  // Staff usually know the customer, not the policy number: a query without digits searches names,
  // and choosing a customer lists that customer's policies.
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const byName = !!query && !/\d/.test(query);
  const policyCustomer = customerId || picked?.id;
  const choices = useCustomerResource(
    selected || (byName && !policyCustomer)
      ? null
      : '/api/policies?' +
          new URLSearchParams({
            pageSize: '20',
            includeLabels: 'true',
            searchMode: 'prefix',
            ...(query && !picked && !byName ? { search: query } : {}),
            ...(policyCustomer ? { customerId: policyCustomer } : {}),
          }),
    policyListReadSchema,
  );
  const customers = useCustomerResource(
    selected || customerId || picked || !byName || query.length < 2
      ? null
      : '/api/customers?' + new URLSearchParams({ limit: '8', search: query }),
    customerListReadSchema,
  );
  const decoder = useMemo(() => policyDetailFor(selected), [selected]);
  const policy = useCustomerResource(
    selected ? '/api/policies/' + encodeURIComponent(selected) : null,
    decoder,
  );
  const candidate = policy.data;
  const customerMismatch = !!(customerId && candidate && candidate.customerId !== customerId);
  const eligible = !!candidate && canStartClaim(candidate, customerId);
  const selectionError =
    selected && !policy.loading && !eligible
      ? customerMismatch
        ? 'Bağlantıdaki poliçe seçili müşteriye ait değil.'
        : candidate
          ? 'Bu poliçeye yeni hasar dosyası açılamaz.'
          : (policy.error?.message ?? 'Poliçe kullanılamıyor veya bu kayda erişiminiz yok.')
      : '';
  const options = choices.data?.items.filter((item) => canStartClaim(item, customerId));
  useEffect(() => {
    title.current?.focus();
  }, [selected, selectionError]);
  return (
    <>
      {!selected ? (
        <RecordEditorLayout
          id="claim-policy-selection-title"
          title="Hasar için poliçe seçin"
          titleRef={title}
          back="Hasar listesine dön"
          onBack={onClose}
          locked={false}
          context={<p>Yeni hasar dosyası</p>}
        >
          <div className="operation-policy-picker">
            <form
              aria-label="Hasar için poliçe ara"
              method="get"
              onSubmit={(e) => {
                e.preventDefault();
                const next = search.trim();
                setPicked(null);
                if (next === query) choices.reload();
                else setQuery(next);
              }}
            >
              <label htmlFor="claim-policy-q">
                {customerId
                  ? 'Poliçe numarası ile ara'
                  : 'Müşteri adı veya poliçe numarası ile ara'}
              </label>
              <div className="operation-policy-search-input">
                <input
                  id="claim-policy-q"
                  name="search"
                  value={search}
                  maxLength={80}
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <Button type="submit" variant="outline">
                  Ara
                </Button>
              </div>
            </form>
            <div className="operation-policy-choice">
              <label htmlFor="claim-policy">Poliçe seçin</label>
              <select
                id="claim-policy"
                name="policyId"
                value=""
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Seçin</option>
                {options?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} · {p.labels?.insurerName ?? 'Poliçe'} ·{' '}
                    {p.labels?.branchName ?? ''}
                    {!policyCustomer && p.labels?.customerDisplayName
                      ? ` · ${p.labels.customerDisplayName}`
                      : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {picked ? (
            <p className="operation-meta">
              Seçili müşteri: <strong>{picked.name}</strong>{' '}
              <Button type="button" variant="ghost" onClick={() => setPicked(null)}>
                Değiştir
              </Button>
            </p>
          ) : (
            !!customers.data?.items.length && (
              <div className="claim-customer-matches" role="group" aria-label="Eşleşen müşteriler">
                <span>Müşteriyi seçin:</span>
                {customers.data.items.map((customer) => (
                  <Button
                    key={customer.id}
                    type="button"
                    variant="outline"
                    onClick={() => setPicked({ id: customer.id, name: customer.displayName })}
                  >
                    {customer.displayName}
                    {customer.phone ? ` · ${customer.phone}` : ''}
                  </Button>
                ))}
              </div>
            )
          )}
          {choices.loading && <p role="status">Poliçeler yükleniyor…</p>}
          {choices.error && (
            <div>
              <p role="alert">{choices.error.message}</p>
              {choices.error.status >= 500 && (
                <Button onClick={choices.reload}>Poliçeleri yeniden yükle</Button>
              )}
            </div>
          )}
          {options?.length === 0 && (
            <p role="status">
              Uygun poliçe bulunamadı. Başka bir poliçe numarası veya müşteri adı deneyin.
            </p>
          )}
          {byName && !policyCustomer && customers.data?.items.length === 0 && (
            <p role="status">Bu adla müşteri bulunamadı.</p>
          )}
          <p className="operation-meta">
            İlk 20 kayıt gösterilir. Eski dönem poliçeleri de seçilebilir; hasar tarihi poliçe
            döneminde olmalıdır.
          </p>
        </RecordEditorLayout>
      ) : selectionError ? (
        <div className="finance-record">
          <h2 ref={title} tabIndex={-1}>
            Poliçe seçimini kontrol edin
          </h2>
          <p role="alert" className="customer-error">
            {selectionError}
          </p>
          <div className="customer-form-actions">
            {policy.error && policy.error.status >= 500 && (
              <Button variant="outline" onClick={policy.reload}>
                Seçili poliçeyi yeniden yükle
              </Button>
            )}
            <Button
              type="button"
              onClick={() => {
                onChoosePolicy();
                setSelected('');
              }}
            >
              Poliçe seç
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (customerMismatch) onChoosePolicy();
                onClose();
              }}
            >
              Kapat
            </Button>
          </div>
        </div>
      ) : eligible ? (
        <ClaimEditor policy={candidate} onRisk={onRisk} onDone={onDone} onClose={onClose} />
      ) : (
        <p role="status">Poliçe kontrol ediliyor…</p>
      )}
    </>
  );
}
function ClaimDetailPanel({
  id,
  customerId,
  policyId,
  onRisk,
  onClose,
  onChanged,
}: {
  id: string;
  customerId: string;
  policyId: string;
  onRisk: (r: TaskOperationRisk) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [before, setBefore] = useState<number | null>(null),
    [editing, setEditing] = useState(false),
    [message, setMessage] = useState(''),
    heading = useRef<HTMLHeadingElement>(null);
  const decoder = useMemo(
    () => claimDetailFor(id, { customerId, policyId }),
    [id, customerId, policyId],
  );
  const r = useCustomerResource(
      '/api/claims/' + encodeURIComponent(id) + (before ? '?before=' + before : ''),
      decoder,
    ),
    d = r.data;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [id]);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnToAction = useRef(false);
  useEffect(() => {
    if (!editing && d && returnToAction.current) {
      returnToAction.current = false;
      (editButton.current ?? heading.current)?.focus();
    }
  }, [d, editing]);
  function closeEditor() {
    returnToAction.current = true;
    setEditing(false);
    onRisk({ dirty: false, unresolved: false });
  }
  function end() {
    closeEditor();
    r.reload();
  }
  return (
    <>
      {!editing && <ReturnToRecords onClick={onClose}>Hasar listesine dön</ReturnToRecords>}
      <section className="claim-record" aria-label="Hasar dosyası detayı" hidden={editing}>
        <div className="finance-record-title">
          <div>
            <div className="claim-record-heading">
              <span className="claim-record-icon">
                <FolderOpen size={21} aria-hidden="true" />
              </span>
              <h1 ref={heading} tabIndex={-1}>
                {d?.claim.fileNumber ?? 'Hasar dosyası'}
              </h1>
              {d && <ClaimStatus status={d.claim.status} prominent />}
              {d && <ClaimIdle status={d.claim.status} updatedAt={d.claim.updatedAt} />}
            </div>
            {d && (
              <p>
                {d.claim.customerName} · {d.claim.insurerName} · {d.claim.branchName}
              </p>
            )}
          </div>
          {d?.canManage && !editing && (
            <Button ref={editButton} onClick={() => setEditing(true)}>
              Durum veya not ekle
            </Button>
          )}
        </div>
        {r.loading && <p role="status">Hasar dosyası yükleniyor…</p>}
        {r.error && (
          <div>
            <p role="alert">{r.error.message}</p>
            <div className="customer-form-actions">
              {r.error.status >= 500 && (
                <Button onClick={r.reload}>Hasar dosyasını yeniden yükle</Button>
              )}
              {r.error.status === 400 && before && (
                <Button variant="outline" onClick={() => setBefore(null)}>
                  Son kayıtlara dön
                </Button>
              )}
            </div>
          </div>
        )}
        {d && (
          <>
            {message && (
              <p role="status" className="finance-notice">
                {message}
              </p>
            )}
            {d.claim.note && (
              <div className="claim-last-note">
                <strong>Son gelişme</strong>
                <p>{d.claim.note}</p>
              </div>
            )}
            <dl className="claim-summary">
              <div>
                <dt>
                  <FileText size={16} aria-hidden="true" /> Poliçe
                </dt>
                <dd>{d.claim.policyNumber}</dd>
              </div>
              <div>
                <dt>
                  <CalendarDays size={16} aria-hidden="true" /> Hasar tarihi
                </dt>
                <dd>{policyDate(d.claim.lossDate)}</dd>
              </div>
              <div>
                <dt>Referans kişi</dt>
                <dd>{d.claim.referenceName ?? 'Belirtilmedi'}</dd>
              </div>
              <div>
                <dt>
                  <UserRound size={16} aria-hidden="true" /> Eksper
                </dt>
                <dd>
                  {d.claim.expertName ?? 'Belirtilmedi'}
                  {d.claim.expertContact && <small>{d.claim.expertContact}</small>}
                </dd>
              </div>
            </dl>
            {d.claim.parentArchived && <p>İşleme kapalı kayıtların geçmişi görüntüleniyor.</p>}
            <section className="finance-record" aria-labelledby="claim-history-title">
              <h3 id="claim-history-title">İşlem ve not geçmişi</h3>
              {!d.history.length && <p>Henüz işlem geçmişi yok.</p>}
              {!!d.history.length && (
                <ol className="finance-history claim-history" role="list">
                  {d.history.map((h) => (
                    <li key={h.version}>
                      <div>
                        <ClaimStatus status={h.fields.status} />
                        <small>
                          {new Intl.DateTimeFormat('tr-TR', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                            timeZone: 'Europe/Istanbul',
                          }).format(new Date(h.createdAt))}
                        </small>
                        <p>{h.fields.note ?? 'Hasar dosyası oluşturuldu.'}</p>
                        <small>
                          Hasar: {policyDate(h.fields.lossDate)} · Dosya:{' '}
                          {h.fields.fileNumber ?? 'Henüz verilmedi'} · Eksper:{' '}
                          {h.fields.expertName ?? 'Belirtilmedi'} {h.fields.expertContact ?? ''}
                        </small>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <div className="customer-form-actions">
              {before && (
                <Button variant="outline" disabled={editing} onClick={() => setBefore(null)}>
                  Son kayıtlar
                </Button>
              )}
              {d.nextHistoryVersion && (
                <Button
                  variant="outline"
                  disabled={editing}
                  onClick={() => setBefore(d.nextHistoryVersion)}
                >
                  Önceki kayıtlar
                </Button>
              )}
            </div>
            {!editing && (
              <Button asChild variant="outline">
                <Link to={'/policies/' + encodeURIComponent(d.claim.policyId)}>
                  Poliçeyi aç <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
            )}
          </>
        )}
      </section>
      {editing && d && (
        <ClaimEditor
          detail={d}
          onRisk={onRisk}
          onClose={end}
          onDone={() => {
            setMessage('Güncelleme kaydedildi ve geçmiş kontrol edildi.');
            setBefore(null);
            closeEditor();
            if (!before) r.reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}
export default function ClaimsPage() {
  const [params, setParams] = useSearchParams(),
    [q, setQ] = useState(params.get('q') ?? ''),
    [status, setStatus] = useState(params.get('status') ?? 'ALL'),
    [from, setFrom] = useState(params.get('from') ?? ''),
    [to, setTo] = useState(params.get('to') ?? ''),
    [branch, setBranch] = useState(params.get('branchId') ?? ''),
    [creating, setCreating] = useState(false),
    [risk, setRisk] = useState<TaskOperationRisk>({ dirty: false, unresolved: false }),
    [message, setMessage] = useState(''),
    [filterError, setFilterError] = useState('');
  const onRisk = useCallback(
      (r: TaskOperationRisk) =>
        setRisk((p) => (p.dirty === r.dirty && p.unresolved === r.unresolved ? p : r)),
      [],
    ),
    locked = risk.dirty || risk.unresolved,
    query = new URLSearchParams(params);
  query.delete('file');
  const customerId = params.get('customerId') ?? '';
  const route = useLocation();
  const profileReturn = customerManagementReturn(route.state, customerId);
  const policyId = params.get('policyId') ?? '';
  const decoder = useMemo(() => claimPageFor({ customerId, policyId }), [customerId, policyId]);
  const url = '/api/claims?' + query;
  const list = useCustomerResource(url, decoder),
    catalogs = useCustomerResource<SelectableCatalogsDto>(
      list.data ? '/api/catalogs/selectable' : null,
    ),
    selected = params.get('file');
  const panel = usePanelReturn(creating ? 'new' : selected, url, !!list.data, false);
  const qParam = params.get('q') ?? '',
    statusParam = params.get('status') ?? 'ALL',
    fromParam = params.get('from') ?? '',
    toParam = params.get('to') ?? '',
    branchParam = params.get('branchId') ?? '';
  useEffect(() => {
    setQ(qParam);
    setStatus(statusParam);
    setFrom(fromParam);
    setTo(toParam);
    setBranch(branchParam);
    setFilterError('');
  }, [qParam, statusParam, fromParam, toParam, branchParam]);
  function open(id: string | null) {
    const next = new URLSearchParams(params);
    if (id) next.set('file', id);
    else next.delete('file');
    setParams(next, { replace: id === null, state: route.state });
    setCreating(false);
    onRisk({ dirty: false, unresolved: false });
  }
  function clearPolicyFilter() {
    if (!params.has('policyId')) return;
    const next = new URLSearchParams(params);
    next.delete('policyId');
    next.delete('cursor');
    setParams(next, { replace: true, state: route.state });
  }
  function filters(e: FormEvent) {
    e.preventDefault();
    if (locked) return;
    if (from && to && from > to) {
      setFilterError('Başlangıç tarihi bitişten sonra olamaz.');
      return;
    }
    setFilterError('');
    const next = new URLSearchParams(query);
    next.delete('cursor');
    for (const [key, value] of Object.entries({
      q: q.trim(),
      status,
      from,
      to,
      branchId: branch,
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { state: route.state });
  }
  return (
    <div className="customer-modern finance-page claims-page" ref={panel.page}>
      <CustomerNumberGuard
        label="Hasar kaydı"
        dirty={risk.dirty}
        unresolved={risk.unresolved}
        protectSearch
      />
      {message && (
        <p role="status" className="finance-notice">
          {message}
        </p>
      )}
      {(creating || selected) && (
        <CustomerEditDialog
          wide
          title={creating ? 'Yeni dosya' : 'Dosya ayrıntıları'}
          closeLabel="Hasar panelini kapat"
          onDismiss={locked ? undefined : () => open(null)}
        >
          {creating ? (
            <ClaimCreate
              key={customerId}
              policyId={policyId}
              customerId={customerId}
              onChoosePolicy={clearPolicyFilter}
              onRisk={onRisk}
              onClose={() => {
                setCreating(false);
                onRisk({ dirty: false, unresolved: false });
              }}
              onDone={(d) => {
                setMessage('Hasar kaydı oluşturuldu ve geçmiş kontrol edildi.');
                open(d.claim.id);
                list.reload();
              }}
            />
          ) : (
            selected && (
              <ClaimDetailPanel
                key={JSON.stringify([selected, customerId, policyId])}
                id={selected}
                customerId={customerId}
                policyId={policyId}
                onRisk={onRisk}
                onClose={() => open(null)}
                onChanged={list.reload}
              />
            )
          )}
        </CustomerEditDialog>
      )}
      <div
        className="finance-list"
        inert={creating || !!selected}
        aria-hidden={creating || !!selected || undefined}
      >
        {profileReturn && (
          <BackLink to={profileReturn.to} state={profileReturn.state}>
            Müşteri işlemlerine dön
          </BackLink>
        )}
        <PageHeader
          title="Hasar Dosyaları"
          action={
            list.data?.canManage ? (
              <Button
                disabled={locked}
                data-panel-trigger="new"
                onClick={(event) => {
                  panel.remember(event);
                  open(null);
                  setCreating(true);
                  setMessage('');
                }}
              >
                Yeni hasar kaydı
              </Button>
            ) : undefined
          }
        />
        <search>
          <form aria-label="Hasar filtreleri" className="finance-filters" onSubmit={filters}>
            <fieldset disabled={locked}>
              <legend className="sr-only">Dosya arama ve filtreler</legend>
              <label className="operation-search-field">
                Müşteri, dosya veya poliçe no ara
                <input
                  name="q"
                  value={q}
                  maxLength={80}
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => setQ(e.target.value)}
                />
              </label>
              <label>
                Branş
                <select name="branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
                  <option value="">Tümü</option>
                  {catalogs.data?.branches?.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="operation-due-field">
                Durum
                <select name="status" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="ALL">Tümü</option>
                  {Object.entries(claimStatuses).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <details className="claim-date-filter directory-filter">
                <summary>
                  <CalendarDays aria-hidden="true" /> Hasar tarihi aralığı
                </summary>
                <div className="claim-date-fields directory-filter-fields">
                  <label>
                    Başlangıç
                    <input
                      name="from"
                      type="date"
                      value={from}
                      onInput={(e) => setFrom(e.currentTarget.value)}
                      onChange={(e) => setFrom(e.target.value)}
                    />
                  </label>
                  <label>
                    Bitiş
                    <input
                      name="to"
                      type="date"
                      value={to}
                      onInput={(e) => setTo(e.currentTarget.value)}
                      onChange={(e) => setTo(e.target.value)}
                    />
                  </label>
                </div>
              </details>
              <div className="operation-filter-actions">
                <Button type="submit" className="directory-search-submit">
                  <Search aria-hidden="true" />
                  Ara
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setQ('');
                    setStatus('ALL');
                    setFrom('');
                    setTo('');
                    setBranch('');
                    setFilterError('');
                    setCreating(false);
                    setParams(profileReturn ? { customerId } : {}, { state: route.state });
                  }}
                >
                  Temizle
                </Button>
              </div>
            </fieldset>
          </form>
        </search>
        {filterError && <p role="alert">{filterError}</p>}
        {(params.has('customerId') || params.has('policyId')) && (
          <p className="operation-meta">
            {profileReturn
              ? 'Bu müşteriye ait hasar dosyaları gösteriliyor.'
              : 'Seçtiğiniz müşteri veya poliçeye bağlı dosyalar gösteriliyor. Tümü için filtreleri temizleyin.'}
          </p>
        )}
        {list.loading && <p role="status">Hasar dosyaları yükleniyor…</p>}
        {list.error && (
          <div>
            <p role="alert">{list.error.message}</p>
            <div className="customer-form-actions">
              {list.error.status >= 500 && (
                <Button disabled={locked} onClick={list.reload}>
                  Listeyi yeniden yükle
                </Button>
              )}
              {params.has('cursor') && (list.error.status >= 500 || list.error.status === 400) && (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.delete('cursor');
                    setParams(next, { state: route.state });
                  }}
                >
                  İlk sayfaya dön
                </Button>
              )}
            </div>
          </div>
        )}
        {list.data && (
          <>
            <div
              className="finance-table-wrap"
              ref={panel.table}
              tabIndex={0}
              role="region"
              aria-label="Hasar dosyaları"
            >
              <table
                className="finance-table claim-table"
                role="table"
                aria-label="Hasar dosyaları"
              >
                <thead role="rowgroup">
                  <tr role="row">
                    {[
                      'Müşteri / Poliçe',
                      'Durum',
                      'Dosya no / Hasar tarihi',
                      'Şirket / Branş',
                      'Eksper',
                      'Son gelişme',
                      'İşlem',
                    ].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {list.data.items.map((c) => (
                    <tr key={c.id} role="row">
                      <th scope="row" role="rowheader">
                        {c.customerName}
                        <small>{c.policyNumber}</small>
                      </th>
                      <td role="cell" className="operation-row-status">
                        <ClaimStatus status={c.status} />
                        <ClaimIdle status={c.status} updatedAt={c.updatedAt} />
                      </td>
                      <td role="cell" data-label="Dosya / Tarih" className="operation-row-key">
                        <div>
                          <strong>{c.fileNumber ?? 'Numara bekleniyor'}</strong>
                          <small>{policyDate(c.lossDate)}</small>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="Şirket / Branş"
                        className="operation-row-secondary"
                      >
                        <div>
                          {c.insurerName}
                          <small>{c.branchName}</small>
                        </div>
                      </td>
                      <td role="cell" data-label="Eksper" className="operation-row-secondary">
                        {c.expertName ?? 'Belirtilmedi'}
                      </td>
                      <td
                        role="cell"
                        data-label={c.note ? 'Son gelişme' : undefined}
                        className="claim-row-note"
                      >
                        {c.note ? <p className="claim-note-preview">{c.note}</p> : '—'}
                      </td>
                      <td role="cell" className="operation-row-action">
                        <Button
                          disabled={locked || creating}
                          variant="outline"
                          data-panel-trigger={c.id + ':detail'}
                          onClick={(event) => {
                            panel.remember(event);
                            setMessage('');
                            open(c.id);
                          }}
                        >
                          Dosyayı aç <ArrowRight aria-hidden="true" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!list.data.items.length && (
                <p className="finance-empty">Bu filtrelerde hasar dosyası yok.</p>
              )}
            </div>
            <RecordPagination
              first={
                params.has('cursor')
                  ? () => {
                      const next = new URLSearchParams(params);
                      next.delete('cursor');
                      setParams(next, { state: route.state });
                    }
                  : undefined
              }
              next={
                list.data.nextCursor
                  ? () => {
                      const next = new URLSearchParams(params);
                      next.set('cursor', list.data!.nextCursor!);
                      setParams(next, { state: route.state });
                    }
                  : undefined
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
