import { TrialHint } from '../../components/TrialHint';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArrowRight, Banknote, CalendarDays, Search, Wallet, X } from 'lucide-react';
import {
  financeMethodLabels,
  financeReasons,
  type FinanceDetail,
  type FinanceEntry,
  type FinanceReceivable,
} from '../../../shared/finance';
import { Button } from '../../components/ui/button';
import { RecordStatus } from '../../components/ui/record-status';
import { PageHeader } from '../../components/layout/PageContainer';
import { RecordPagination, ReturnToRecords } from '../../components/layout/OperationalNavigation';
import { usePanelReturn } from '../../components/layout/use-panel-return';
import { useCustomerResource } from '../customers/customer-resource';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import type { TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { policyDate, policyMoney } from '../policies/policy-display';
import { FinanceEditor } from './FinanceEditor';
import { financeDetailFor, financePageSchema } from './finance-read-schemas';
import { policyDetailFor } from '../policies/policy-read-schemas';
import { useRenewalResume } from '../renewals/use-renewal-resume';

const reviewLabels = {
  CREDIT: 'Müşteri lehine fark',
  BLOCKED: 'Arşiv veya para birimi değişikliği',
  PREMIUM: 'Prim kontrolü',
  INACTIVE: 'Poliçe iptali',
};
const dueLabel = (value: string) => (value ? policyDate(value) : 'Vade belirlenmedi');
const stateLabels = {
  OPEN: 'Açık',
  PARTIAL: 'Kısmi tahsilat',
  COLLECTED: 'Tahsil edildi',
  OVERDUE: 'Gecikmiş',
  VOIDED: 'İptal edilmiş kayıt',
};
function FinanceStatus({
  state,
  prominent,
}: {
  state: FinanceReceivable['state'];
  prominent?: boolean;
}) {
  const tone =
    state === 'OVERDUE'
      ? 'danger'
      : state === 'PARTIAL'
        ? 'waiting'
        : state === 'COLLECTED'
          ? 'success'
          : state === 'OPEN'
            ? 'info'
            : 'neutral';
  return (
    <RecordStatus tone={tone} data-emphasis={prominent ? 'strong' : undefined}>
      {stateLabels[state]}
    </RecordStatus>
  );
}
function PolicyReady({
  id,
  onRisk,
  onDone,
  onClose,
}: {
  id: string;
  onRisk: (r: TaskOperationRisk) => void;
  onDone: (d: FinanceDetail) => void;
  onClose: () => void;
}) {
  const [scope] = useSearchParams();
  const decoder = useMemo(() => policyDetailFor(id), [id]);
  const r = useCustomerResource('/api/policies/' + encodeURIComponent(id), decoder);
  const check = useCustomerResource(
    '/api/finance/receivables?view=ALL&policyId=' + encodeURIComponent(id),
    financePageSchema,
  );
  const existing = check.data?.items.find((item) => item.status === 'ACTIVE');
  if (check.loading) return <p role="status">Borç kaydı kontrol ediliyor…</p>;
  if (check.error || existing || check.data?.nextCursor)
    return (
      <div className="customer-form-actions">
        {check.error ? (
          <p role="alert">Borç kaydı kontrol edilemedi.</p>
        ) : (
          <>
            <p>
              {existing
                ? 'Bu poliçede zaten borç kaydı var.'
                : 'Önce poliçe geçmişini kontrol edin.'}
            </p>
            <Button asChild>
              <Link
                to={
                  '/finance?view=ALL&policyId=' +
                  encodeURIComponent(id) +
                  (existing ? '&receivable=' + encodeURIComponent(existing.id) : '')
                }
              >
                Tahsilatları aç
              </Link>
            </Button>
          </>
        )}
        <Button variant="outline" onClick={onClose}>
          Vazgeç
        </Button>
      </div>
    );
  const policy = r.data;
  if (r.loading) return <p role="status">Poliçe kontrol ediliyor…</p>;
  if (
    !policy ||
    policy.archivedAt ||
    policy.status !== 'ACTIVE' ||
    (scope.has('customerId') && policy.customerId !== scope.get('customerId'))
  ) {
    return (
      <>
        <p role="alert">
          {policy
            ? 'Bu poliçeye yeni alacak kaydı açılamaz.'
            : (r.error?.message ?? 'Poliçe kullanılamıyor veya erişim yetkiniz yok.')}
        </p>
        {r.error && r.error.status >= 500 && (
          <Button variant="outline" onClick={r.reload}>
            Poliçeyi yeniden yükle
          </Button>
        )}
        <Button variant="outline" onClick={onClose}>
          Kapat
        </Button>
      </>
    );
  }
  return (
    <FinanceEditor
      kind="CREATE"
      canCorrect={check.data?.canCorrect}
      policy={policy}
      onRisk={onRisk}
      onDone={onDone}
      onClose={onClose}
    />
  );
}
function Detail({
  quick,
  id,
  onRisk,
  onClose,
  onChanged,
  onNext,
  saved,
}: {
  onNext: () => void;
  saved: string;
  id: string;
  onRisk: (r: TaskOperationRisk) => void;
  onClose: () => void;
  onChanged: () => void;
  quick: boolean;
}) {
  const [before, setBefore] = useState(''),
    [revisionBefore, setRevisionBefore] = useState<number | null>(null),
    [operation, setOperation] = useState<'COLLECT' | 'REVERSE' | 'ADJUST' | 'VOID' | null>(null),
    [entry, setEntry] = useState<FinanceEntry | undefined>(),
    [message, setMessage] = useState(saved);
  const [scope] = useSearchParams();
  const decoder = useMemo(() => financeDetailFor(id), [id]);
  const r = useCustomerResource(
      '/api/finance/receivables/' +
        encodeURIComponent(id) +
        '?' +
        new URLSearchParams({
          ...(before ? { entriesBefore: before } : {}),
          ...(revisionBefore ? { revisionsBefore: String(revisionBefore) } : {}),
        }),
      decoder,
    ),
    mismatch =
      !!r.data &&
      ((scope.has('policyId') && scope.get('policyId') !== r.data.receivable.policyId) ||
        (scope.has('customerId') && scope.get('customerId') !== r.data.receivable.customerId)),
    d = mismatch ? undefined : r.data;
  const auto = useRef(quick);
  useEffect(() => {
    if (!d || !auto.current) return;
    auto.current = false;
    if (
      d.canManage &&
      d.receivable.status === 'ACTIVE' &&
      !d.receivable.review &&
      d.receivable.remainingMinor > 0
    )
      setOperation('COLLECT');
  }, [d]);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, [id]);
  const actions = useRef<HTMLDivElement>(null);
  const record = useRef<HTMLElement>(null);
  const operationTrigger = useRef<string>(null);
  const returnToAction = useRef(false);
  useEffect(() => {
    if (!operation && d && returnToAction.current) {
      returnToAction.current = false;
      const trigger = Array.from(
        record.current?.querySelectorAll<HTMLButtonElement>('button[data-finance-action]') ?? [],
      ).find((button) => button.dataset.financeAction === operationTrigger.current);
      const disclosure = trigger?.closest('details');
      if (disclosure) disclosure.open = true;
      (
        trigger ??
        actions.current?.querySelector<HTMLElement>('button,summary') ??
        titleRef.current
      )?.focus();
    }
  }, [d, operation]);
  function startOperation(kind: NonNullable<typeof operation>, item?: FinanceEntry) {
    setMessage('');
    operationTrigger.current = item ? 'REVERSE:' + item.id : kind;
    setEntry(item);
    setOperation(kind);
  }
  if (mismatch)
    return (
      <>
        <p role="alert">Borç kaydı seçilen müşteri veya poliçeyle eşleşmiyor.</p>
        <Button onClick={onClose}>Tahsilat listesine dön</Button>
      </>
    );
  const closeEditor = () => {
    returnToAction.current = true;
    setOperation(null);
    onRisk({ dirty: false, unresolved: false });
  };
  const end = () => {
    closeEditor();
    r.reload();
  };
  return (
    <>
      {!operation && <ReturnToRecords onClick={onClose}>Tahsilat listesine dön</ReturnToRecords>}
      <section
        ref={record}
        className="finance-record"
        aria-label="Alacak ve tahsilat detayı"
        hidden={!!operation}
      >
        <div className="finance-record-title">
          <div>
            <div className="finance-record-heading">
              <span className="finance-record-icon">
                <Wallet size={21} aria-hidden="true" />
              </span>
              <h1 ref={titleRef} tabIndex={-1}>
                {d?.receivable.customerName ?? 'Alacak detayı'}
              </h1>
              {d &&
                (d.receivable.review ? (
                  <strong>Kontrol gerekli</strong>
                ) : (
                  <FinanceStatus state={d.receivable.state} prominent />
                ))}
            </div>
            {d && (
              <p>
                {d.receivable.policyNumber} · {d.receivable.branchName}
                {d.receivable.plate && ' · ' + d.receivable.plate}
                {d.receivable.startDate &&
                  d.receivable.endDate &&
                  ' · ' +
                    policyDate(d.receivable.startDate) +
                    ' – ' +
                    policyDate(d.receivable.endDate)}
              </p>
            )}
          </div>
          {d?.canManage &&
            !d.receivable.review &&
            d.receivable.status === 'ACTIVE' &&
            d.receivable.remainingMinor > 0 && (
              <Button data-finance-action="COLLECT" onClick={() => startOperation('COLLECT')}>
                Tahsilat kaydet
              </Button>
            )}
        </div>
        {message && (
          <div className="finance-saved">
            <p role="status" className="finance-notice">
              {message}
            </p>
            {d?.canManage && (
              <Button variant="outline" type="button" onClick={onNext}>
                Sıradaki ödeme
              </Button>
            )}
          </div>
        )}
        {r.loading && <p role="status">Alacak ve geçmişi yükleniyor…</p>}
        {r.error && (
          <div>
            <p role="alert">{r.error.message}</p>
            <div className="customer-form-actions">
              {r.error.status >= 500 && <Button onClick={r.reload}>Alacağı yeniden yükle</Button>}
              {r.error.status === 400 && (before || revisionBefore) && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setBefore('');
                    setRevisionBefore(null);
                  }}
                >
                  Son işlemlere dön
                </Button>
              )}
            </div>
          </div>
        )}
        {d && (
          <>
            {d.receivable.review && d.receivable.status === 'ACTIVE' && (
              <p role="alert">
                {d.receivable.review === 'CREDIT'
                  ? 'Müşteri lehine fark ' +
                    policyMoney(d.receivable.creditMinor ?? 0, d.receivable.currency) +
                    '. Henüz iade kaydedilmedi.'
                  : d.receivable.review === 'BLOCKED'
                    ? 'Arşiv durumunu ve para birimini kontrol edin. Tahsilat durduruldu.'
                    : d.receivable.review === 'INACTIVE'
                      ? 'Poliçe iptal edildi. Önce müşterinin kesin borcunu doğrulayın.'
                      : 'Prim değişti veya daha önce doğrulanmadı. Güncel prim ' +
                        policyMoney(d.receivable.premiumMinor!, d.receivable.currency) +
                        '.'}{' '}
                {!d.canCorrect && 'Acente sahibinin kontrolü gerekiyor.'}
              </p>
            )}
            <dl className="finance-balance">
              <div className="finance-balance-key">
                <dt>
                  <Wallet size={16} aria-hidden="true" />{' '}
                  {d.receivable.review ? 'Kontrol öncesi kalan' : 'Kalan borç'}
                </dt>
                <dd>{policyMoney(d.receivable.remainingMinor, d.receivable.currency)}</dd>
              </div>
              <div>
                <dt>
                  <Banknote size={16} aria-hidden="true" /> Tahsil edilen
                </dt>
                <dd>{policyMoney(d.receivable.collectedMinor, d.receivable.currency)}</dd>
              </div>
              <div>
                <dt>
                  <CalendarDays size={16} aria-hidden="true" /> Vade
                </dt>
                <dd>{dueLabel(d.receivable.dueDate)}</dd>
              </div>
              <div>
                <dt>Toplam borç</dt>
                <dd>{policyMoney(d.receivable.amountMinor, d.receivable.currency)}</dd>
              </div>
            </dl>
            {d.canCorrect && d.receivable.review && d.receivable.review !== 'BLOCKED' && (
              <Button data-finance-action="ADJUST" onClick={() => startOperation('ADJUST')}>
                Borcu kesinleştir
              </Button>
            )}
            {!operation &&
              d.canManage &&
              (!d.receivable.review || (d.canCorrect && d.receivable.collectedMinor === 0)) &&
              d.receivable.status === 'ACTIVE' && (
                <div
                  ref={actions}
                  className="operation-actions"
                  role="group"
                  aria-label="Alacak işlemleri"
                >
                  <details className="operation-more">
                    <summary>Diğer işlemler</summary>
                    <div className="operation-actions">
                      {!d.receivable.review && (
                        <Button
                          data-finance-action="ADJUST"
                          variant="outline"
                          onClick={() => startOperation('ADJUST')}
                        >
                          {d.canCorrect ? 'Alacağı veya vadeyi düzelt' : 'Vade belirle'}
                        </Button>
                      )}
                      {d.canCorrect && d.receivable.collectedMinor === 0 && (
                        <Button
                          variant="outline"
                          className="operation-danger"
                          data-finance-action="VOID"
                          onClick={() => startOperation('VOID')}
                        >
                          Alacağı iptal et
                        </Button>
                      )}
                    </div>
                  </details>
                </div>
              )}
            <h3>Tahsilat geçmişi</h3>
            {!d.entries.length && <p>Tahsilat kaydı yok.</p>}
            <ul className="finance-history" role="list">
              {d.entries.map((e) => (
                <li key={e.id}>
                  <div>
                    <strong>
                      {e.kind === 'REVERSAL' ? 'Ters kayıt' : 'Tahsilat'} ·{' '}
                      {policyMoney(e.amountMinor, d.receivable.currency)}
                    </strong>
                    <p>
                      {policyDate(e.receivedDate)} · {financeMethodLabels[e.method]}
                      {e.actorName && ' · ' + e.actorName}
                      {' · ' +
                        new Date(e.createdAt).toLocaleString('tr-TR', {
                          timeZone: 'Europe/Istanbul',
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      {e.reasonCode ? ' · ' + financeReasons[e.reasonCode] : ''}
                      {e.reversed ? ' · Ters kaydı var' : ''}
                    </p>
                  </div>
                  {e.kind === 'PAYMENT' &&
                    !e.reversed &&
                    d.canCorrect &&
                    !operation &&
                    d.canManage &&
                    d.receivable.status === 'ACTIVE' && (
                      <Button
                        variant="outline"
                        data-finance-action={'REVERSE:' + e.id}
                        onClick={() => startOperation('REVERSE', e)}
                      >
                        Hatalı kaydı düzelt
                      </Button>
                    )}
                </li>
              ))}
            </ul>
            <div className="customer-form-actions">
              {before && (
                <Button disabled={!!operation} variant="outline" onClick={() => setBefore('')}>
                  Son tahsilatlar
                </Button>
              )}
              {d.entriesNextCursor && (
                <Button
                  disabled={!!operation}
                  variant="outline"
                  onClick={() => setBefore(d.entriesNextCursor!)}
                >
                  Önceki tahsilatlar
                </Button>
              )}
            </div>
            <details className="finance-revisions">
              <summary>Alacak ve vade değişiklikleri</summary>
              <ul>
                {d.revisions.map((v) => (
                  <li key={v.version}>
                    {new Date(v.createdAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}{' '}
                    · {v.actorName} · {policyMoney(v.amountMinor, d.receivable.currency)} · Vade{' '}
                    {dueLabel(v.dueDate)} ·{' '}
                    {v.status === 'VOIDED'
                      ? 'İptal'
                      : v.reasonCode
                        ? financeReasons[v.reasonCode]
                        : 'İlk kayıt'}
                  </li>
                ))}
              </ul>
              <div className="customer-form-actions">
                {revisionBefore && (
                  <Button disabled={!!operation} onClick={() => setRevisionBefore(null)}>
                    Son düzeltmeler
                  </Button>
                )}
                {d.revisionsNextCursor && (
                  <Button
                    disabled={!!operation}
                    onClick={() => setRevisionBefore(d.revisionsNextCursor!)}
                  >
                    Önceki düzeltmeler
                  </Button>
                )}
              </div>
            </details>
            {!operation && (
              <div className="customer-form-actions">
                <Button asChild variant="outline">
                  <Link to={'/customers/' + encodeURIComponent(d.receivable.customerId)}>
                    Müşteri kartı
                  </Link>
                </Button>
                <Button asChild variant="outline">
                  <Link to={'/policies/' + encodeURIComponent(d.receivable.policyId)}>
                    Poliçeyi aç <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            )}
          </>
        )}
      </section>
      {operation && d && (
        <FinanceEditor
          kind={operation}
          detail={d}
          entry={entry}
          onRisk={onRisk}
          onClose={end}
          onDone={() => {
            setMessage('İşlem kaydedildi ve güncel bakiye kontrol edildi.');
            setBefore('');
            setRevisionBefore(null);
            closeEditor();
            if (!before && !revisionBefore) r.reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}
export default function FinancePage() {
  const [params, setParams] = useSearchParams(),
    [search, setSearch] = useState(''),
    [term, setTerm] = useState(''),
    [searchCursor, setSearchCursor] = useState<string>(),
    [creating, setCreating] = useState(''),
    searchBox = useRef<HTMLInputElement>(null),
    [message, setMessage] = useState(''),
    [risk, setRisk] = useState<TaskOperationRisk>({ dirty: false, unresolved: false });
  const onRisk = useCallback(
      (r: TaskOperationRisk) =>
        setRisk((p) => (p.dirty === r.dirty && p.unresolved === r.unresolved ? p : r)),
      [],
    ),
    locked = risk.dirty || risk.unresolved;
  const paid = params.get('view') === 'COLLECTED';
  const scoped = params.has('customerId') || params.has('policyId');
  const cursor = term ? searchCursor : params.get('cursor');
  const query = new URLSearchParams({
    view: paid ? 'COLLECTED' : 'OPEN',
    desk: '1',
    ...(cursor ? { cursor } : {}),
    ...(params.get('customerId') ? { customerId: params.get('customerId')! } : {}),
    ...(params.get('policyId') ? { policyId: params.get('policyId')! } : {}),
  });
  const url = '/api/finance/receivables?' + query;
  const selected = params.get('receivable');
  const lookup = !!term;
  const list = useCustomerResource(
    lookup ? '/api/finance/search' : url,
    financePageSchema,
    lookup ? JSON.stringify({ ...Object.fromEntries(query), q: term }) : undefined,
  );
  useRenewalResume(!selected && !creating && !locked && !list.loading, list.reload);
  const panel = usePanelReturn(creating ? 'new' : selected, url, !!list.data);
  const waiting = search.trim() !== term;
  useEffect(() => {
    if (!waiting || selected || creating || locked) return;
    const timer = setTimeout(() => {
      setSearchCursor(undefined);
      setTerm(search.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [waiting, search, selected, creating, locked]);
  function move(nextCursor?: string) {
    if (term) {
      setSearchCursor(nextCursor);
      return;
    }
    const next = new URLSearchParams(params);
    if (nextCursor) next.set('cursor', nextCursor);
    else next.delete('cursor');
    setParams(next);
  }
  useEffect(() => {
    if (params.get('new') === '1' && params.get('policyId') && !selected && list.data) {
      const next = new URLSearchParams(params);
      next.delete('new');
      const active =
        list.data.items.find((i) => i.status === 'ACTIVE')?.id ??
        list.data.matches?.policies.find((p) => p.receivableId)?.receivableId;
      if (active) next.set('receivable', active);
      else if (list.data.canManage) setCreating(params.get('policyId')!);
      setParams(next, { replace: true });
    }
  }, [params, list.data, selected, setParams]);
  function select(id: string | null, quick = false) {
    if (id === selected) return;
    const next = new URLSearchParams(params);
    next.delete('new');
    next.delete('collect');
    if (quick) next.set('collect', '1');
    if (id) next.set('receivable', id);
    else next.delete('receivable');
    setParams(next, { replace: !id });
  }
  function startSearch() {
    setParams({}, { replace: true });
    setTerm('');
    setSearch('');
    setSearchCursor(undefined);
    setMessage('');
    requestAnimationFrame(() => searchBox.current?.focus());
  }
  function filters(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    setSearchCursor(undefined);
    setTerm(search.trim());
    if (!search.trim()) move();
  }
  const done = (d: FinanceDetail) => {
    setCreating('');
    select(d.receivable.id);
    onRisk({ dirty: false, unresolved: false });
    setMessage(
      d.receivable.collectedMinor ? 'Borç ve ilk tahsilat kaydedildi.' : 'Borç kaydedildi.',
    );
    list.reload();
  };
  return (
    <div className="customer-modern finance-page" ref={panel.page}>
      <CustomerNumberGuard
        label="Tahsilat kaydı"
        dirty={risk.dirty}
        unresolved={risk.unresolved}
        protectSearch
      />
      {creating && (
        <PolicyReady
          id={creating}
          onRisk={onRisk}
          onDone={done}
          onClose={() => {
            setCreating('');
            onRisk({ dirty: false, unresolved: false });
          }}
        />
      )}
      {selected && (
        <Detail
          key={selected}
          onNext={() => startSearch()}
          saved={message}
          quick={params.get('collect') === '1'}
          id={selected}
          onRisk={onRisk}
          onClose={() => {
            select(null);
            setMessage('');
            onRisk({ dirty: false, unresolved: false });
          }}
          onChanged={list.reload}
        />
      )}
      <div className="finance-list" hidden={!!creating || !!selected}>
        <PageHeader title="Tahsilatlar" />
        <div className="finance-tabs finance-main" role="group" aria-label="Tahsilat bölümleri">
          {['Açık Vadeler', 'Ödenenler'].map((label, i) => (
            <Button
              key={label}
              variant="ghost"
              aria-pressed={paid === (i === 1)}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete('cursor');
                next.delete('tab');
                next.delete('due');
                next.set('view', i === 1 ? 'COLLECTED' : 'OPEN');
                setSearchCursor(undefined);
                setParams(next);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <search>
          <form
            method="post"
            className="finance-lookup"
            aria-label="Tahsilat arama"
            onSubmit={filters}
          >
            <label htmlFor="payment-search" className="sr-only">
              Müşteri, poliçe veya plaka ara
            </label>
            <div className="finance-query">
              <input
                id="payment-search"
                ref={searchBox}
                name="q"
                type="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                placeholder="Ad, telefon, plaka veya poliçe no"
                value={search}
                maxLength={80}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Aramayı temizle"
                  onClick={() => {
                    setSearch('');
                    setTerm('');
                    setSearchCursor(undefined);
                    searchBox.current?.focus();
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
            </div>
            <Button type="submit" aria-label="Ara">
              <Search aria-hidden="true" />
              <span>Ara</span>
            </Button>
          </form>
        </search>
        {scoped && (
          <div className="finance-reset">
            <span>{params.has('policyId') ? 'Seçili poliçe' : 'Seçili müşteri'}</span>
            <Button variant="outline" onClick={startSearch}>
              Tüm müşteriler
            </Button>
          </div>
        )}
        {(waiting || list.loading) && <p role="status">Tahsilat kayıtları yükleniyor…</p>}
        {!waiting && list.error && (
          <div>
            <p role="alert">{list.error.message}</p>
            <div className="customer-form-actions">
              {list.error.status >= 500 && (
                <Button disabled={locked} onClick={list.reload}>
                  Listeyi yeniden yükle
                </Button>
              )}
              {cursor && (list.error.status === 400 || list.error.status >= 500) && (
                <Button disabled={locked} variant="outline" onClick={() => move()}>
                  İlk sayfaya dön
                </Button>
              )}
            </div>
          </div>
        )}
        {!waiting && list.data && (
          <>
            {term && (
              <span className="sr-only" role="status">
                {list.data.items.length +
                  (list.data.matches?.policies.length ?? 0) +
                  (list.data.matches?.customers.length ?? 0)}{' '}
                sonuç
              </span>
            )}
            {list.data.totals.length > 0 && (
              <div className="finance-sums" aria-label="Filtrelenmiş kayıtların toplamı">
                <span>{paid ? 'Toplam tahsilat' : 'Kalan borç'}</span>
                {list.data.totals.map((total) => (
                  <strong key={total.currency}>
                    {policyMoney(
                      paid ? total.collectedMinor : total.remainingMinor,
                      total.currency,
                    )}
                  </strong>
                ))}
              </div>
            )}
            {!!list.data.items.length && (
              <>
                <div
                  className="finance-table-wrap"
                  ref={panel.table}
                  tabIndex={0}
                  role="region"
                  aria-label="Acente alacakları"
                >
                  <table
                    className="finance-table payment-table"
                    role="table"
                    aria-label="Acente alacakları"
                  >
                    <thead role="rowgroup">
                      <tr role="row">
                        <th scope="col">Müşteri / Poliçe</th>
                        <th scope="col">{paid ? 'Tahsil edilen' : 'Kalan borç'}</th>
                        {!paid && <th scope="col">Vade</th>}
                        <th scope="col">İşlem</th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {list.data.items.map((r) => (
                        <FinanceRow
                          key={r.id}
                          row={r}
                          paid={paid}
                          disabled={locked || !!creating}
                          canManage={list.data!.canManage}
                          onOpen={(event, quick) => {
                            panel.remember(event);
                            select(r.id, quick);
                            setCreating('');
                            setMessage('');
                          }}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {!list.data.items.length &&
              !list.data.matches?.policies.length &&
              !list.data.matches?.customers.length && (
                <p className="finance-empty">
                  {cursor
                    ? 'Bu sayfada başka kayıt yok.'
                    : paid
                      ? 'Tamamı ödenmiş borç bulunamadı.'
                      : term
                        ? 'Eşleşme yok. Adın, soyadın veya plakanın bir kısmını deneyin.'
                        : scoped
                          ? 'Bu seçimde açık borç yok.'
                          : 'Açık borç yok. İlk ödemeyi girmek için müşteri adını yazın.'}
                </p>
              )}
            {list.data.canManage &&
              list.data.matches &&
              !!(list.data.matches.customers.length || list.data.matches.policies.length) && (
                <div className="finance-matches">
                  {list.data.matches.policies.some((p) => p.state === 'NEW') && (
                    <p className="operation-meta">
                      Borcu doğrulanmamış poliçeler toplama dahil değildir.
                    </p>
                  )}
                  {list.data.matches.policies.map((p) => (
                    <div key={p.policyId} className="finance-movement">
                      <div>
                        <strong>{p.customerName}</strong>
                        <TrialHint name={p.customerName} number={p.policyNumber} />
                        <small>
                          {p.branchName} · {p.policyNumber} {p.plate} · {policyDate(p.startDate)}
                          {p.endDate && ' – ' + policyDate(p.endDate)}
                        </small>
                      </div>
                      <div>
                        {p.state === 'NEW' ? (
                          <>
                            Borç kaydı yok
                            <small>Prim {policyMoney(p.premiumMinor!, p.currency)}</small>
                          </>
                        ) : p.state === 'PAID' ? (
                          'Ödendi'
                        ) : (
                          'Kontrol gerekiyor'
                        )}
                      </div>
                      <Button
                        type="button"
                        variant={p.receivableId ? 'outline' : 'default'}
                        data-panel-trigger={'match-' + p.policyId}
                        onClick={(event) => {
                          panel.remember(event);
                          setMessage('');
                          if (p.receivableId) select(p.receivableId);
                          else setCreating(p.policyId);
                        }}
                      >
                        {p.receivableId ? 'Detayı aç' : 'Borcu doğrula'}
                      </Button>
                    </div>
                  ))}
                  {list.data.matches.customers.map((c) => (
                    <div key={c.customerId} className="finance-movement">
                      <strong>{c.customerName}</strong>
                      <TrialHint name={c.customerName} />
                      <span>Ödeme girilebilecek aktif poliçe görünmüyor.</span>
                      <Button variant="outline" asChild>
                        <Link to={'/customers/' + encodeURIComponent(c.customerId)}>
                          Müşteri kartı
                        </Link>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            <RecordPagination
              first={cursor ? () => move() : undefined}
              next={list.data.nextCursor ? () => move(list.data!.nextCursor!) : undefined}
            />
          </>
        )}
      </div>
    </div>
  );
}
function FinanceRow({
  row: r,
  paid,
  canManage,
  disabled,
  onOpen,
}: {
  row: FinanceReceivable;
  paid: boolean;
  canManage: boolean;
  disabled: boolean;
  onOpen: (event: MouseEvent<HTMLButtonElement>, quick?: boolean) => void;
}) {
  return (
    <tr role="row">
      <th scope="row" role="rowheader">
        {r.customerName}
        <TrialHint name={r.customerName} number={r.policyNumber} />
        <small>{[r.branchName, r.plate, r.policyNumber].filter(Boolean).join(' · ')}</small>
        {r.startDate && r.endDate && (
          <small>
            {policyDate(r.startDate)} – {policyDate(r.endDate)}
          </small>
        )}
      </th>
      <td
        role="cell"
        data-label={paid ? 'Tahsil edilen' : 'Kalan borç'}
        className="finance-money operation-row-key"
      >
        <div>
          {r.review ? (
            <>
              <strong>{reviewLabels[r.review]}</strong>
              <small>
                {r.creditMinor ? policyMoney(r.creditMinor, r.currency) : 'Toplam dışında'}
              </small>
            </>
          ) : (
            <>
              <strong>{policyMoney(paid ? r.collectedMinor : r.remainingMinor, r.currency)}</strong>
              {!paid && r.collectedMinor > 0 && (
                <small>{policyMoney(r.collectedMinor, r.currency)} alındı</small>
              )}
            </>
          )}
        </div>
      </td>
      {!paid && (
        <td role="cell" data-label="Vade">
          <div className={r.state === 'OVERDUE' && !r.review ? 'finance-late' : ''}>
            {r.review ? '—' : r.dueDate ? dueLabel(r.dueDate) : 'Belirlenmedi'}
            {r.state === 'OVERDUE' && !r.review && <small>Vadesi geçti</small>}
          </div>
        </td>
      )}
      <td role="cell" className="operation-row-action">
        <div className="finance-row-buttons">
          {canManage && !r.review && r.remainingMinor > 0 && (
            <Button
              disabled={disabled}
              onClick={(e) => onOpen(e, true)}
              data-panel-trigger={r.id + ':collect'}
            >
              Ödeme ekle
            </Button>
          )}
          <Button
            variant="outline"
            disabled={disabled}
            onClick={onOpen}
            data-panel-trigger={r.id + ':detail'}
          >
            Detayı aç <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      </td>
    </tr>
  );
}
