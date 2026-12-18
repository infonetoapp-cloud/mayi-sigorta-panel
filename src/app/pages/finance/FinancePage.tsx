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
import { ArrowRight, Banknote, CalendarDays, Search, Wallet } from 'lucide-react';
import type { SelectableCatalogsDto } from '../../../shared/types';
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
import { Activity, Pending } from './FinanceActivity';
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
                  {d.receivable.review ? 'Kontrol öncesi kalan' : 'Kalan alacak'}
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
                <dt>Toplam alacak</dt>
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
    [due, setDue] = useState(params.get('due') ?? 'ALL'),
    [branch, setBranch] = useState(params.get('branchId') ?? ''),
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
  const activity = params.get('tab') === 'payments',
    view = params.get('view') ?? 'OPEN',
    dueParam = view === 'COLLECTED' ? 'ALL' : (params.get('due') ?? 'ALL'),
    query = new URLSearchParams({
      view,
      due: dueParam,

      ...(params.get('cursor') ? { cursor: params.get('cursor')! } : {}),
      ...(params.get('customerId') ? { customerId: params.get('customerId')! } : {}),
      ...(params.get('policyId') ? { policyId: params.get('policyId')! } : {}),
      ...(params.get('branchId') ? { branchId: params.get('branchId')! } : {}),
    });
  const url = '/api/finance/receivables?' + query;
  const selected = params.get('receivable');
  const lookup = term || (params.has('customerId') && !params.has('policyId'));
  const list = useCustomerResource(
    lookup ? '/api/finance/search' : url,
    financePageSchema,
    lookup ? JSON.stringify({ ...Object.fromEntries(query), q: term }) : undefined,
  );
  useRenewalResume(!selected && !creating && !locked && !list.loading, list.reload);
  const panel = usePanelReturn(creating ? 'new' : selected, url, !!list.data);
  const branchParam = params.get('branchId') ?? '';
  useEffect(() => {
    setDue(dueParam);
    setBranch(branchParam);
  }, [dueParam, branchParam]);
  const waiting = search.trim() !== term || branch !== branchParam;
  useEffect(() => {
    if (!waiting || selected || creating || locked || activity) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      next.delete('cursor');
      if (branch) next.set('branchId', branch);
      else next.delete('branchId');
      setTerm(search.trim());
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [search, branch, waiting, selected, creating, locked, activity, params, setParams]);
  useEffect(() => {
    if (params.get('new') === '1' && params.get('policyId') && !selected && list.data) {
      const next = new URLSearchParams(params);
      next.delete('new');
      const active = list.data.items.find((i) => i.status === 'ACTIVE');
      if (active) next.set('receivable', active.id);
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
  const catalogs = useCustomerResource<SelectableCatalogsDto>(
    list.error ? null : '/api/catalogs/selectable',
  );
  function startSearch(customer?: string | null) {
    setParams(customer ? { customerId: customer } : {}, { replace: true });
    setTerm('');
    setSearch('');
    setBranch('');
    setMessage('');
    requestAnimationFrame(() => searchBox.current?.focus());
  }
  function filters(e: FormEvent) {
    e.preventDefault();
    if (locked) return;
    const next = new URLSearchParams(query);
    next.delete('cursor');
    setTerm(search.trim());
    next.set('due', view === 'COLLECTED' ? 'ALL' : due);
    if (branch) next.set('branchId', branch);
    else next.delete('branchId');
    setParams(next);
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
        <PageHeader
          title="Tahsilatlar"
          action={
            list.data?.canManage &&
            (activity || view === 'REVIEW' || params.has('policyId')) &&
            !(params.has('policyId') && list.data.items.some((i) => i.status === 'ACTIVE')) ? (
              <Button
                disabled={locked}
                data-panel-trigger="new"
                onClick={(event) => {
                  setMessage('');
                  const policy = params.get('policyId');
                  if (policy) {
                    panel.remember(event);
                    setCreating(policy);
                    return;
                  }
                  startSearch(params.get('customerId'));
                }}
              >
                {params.has('policyId') ? 'Borç ekle' : 'Ödeme veya borç ekle'}
              </Button>
            ) : undefined
          }
        />
        <div className="finance-tabs finance-main" role="group" aria-label="Tahsilat bölümleri">
          {[
            ['debts', 'Borçlar'],
            ['payments', 'Gelen ödemeler'],
            ['review', 'Kontrol gerekenler'],
          ].map(([key, label]) => (
            <Button
              key={key}
              variant="ghost"
              aria-pressed={
                activity
                  ? key === 'payments'
                  : view === 'REVIEW'
                    ? key === 'review'
                    : key === 'debts'
              }
              onClick={() => {
                setTerm('');
                setSearch('');
                setParams(
                  key === 'payments'
                    ? { tab: 'payments' }
                    : key === 'review'
                      ? { view: 'REVIEW' }
                      : {},
                );
              }}
            >
              {label}
              {key === 'review' && list.data?.canManage && list.data.hasPending && (
                <span
                  aria-hidden="true"
                  className="finance-dot"
                  title="Borç bilgisi bekleyen poliçe var"
                />
              )}
            </Button>
          ))}
        </div>
        {activity && list.data ? (
          <Activity
            today={list.data.today}
            visible={!selected && !creating}
            open={(id) => select(id)}
          />
        ) : (
          <>
            {view === 'REVIEW' ? (
              <>
                {list.data?.canManage && !selected && !creating && <Pending />}
                <h2>Kontrol bekleyen borçlar</h2>
                <p className="operation-meta">
                  Bu kayıtlar kesin borç ve geciken tutar toplamlarına dahil edilmez.
                </p>
              </>
            ) : null}
            <search>
              <form
                method="post"
                className="finance-filters finance-search"
                aria-label="Tahsilat filtreleri"
                onSubmit={filters}
              >
                <fieldset disabled={locked}>
                  <legend className="sr-only">Arama ve vade</legend>
                  <label className="operation-search-field" htmlFor="payment-search">
                    Müşteri, poliçe veya plaka ara
                    <input
                      id="payment-search"
                      ref={searchBox}
                      name="q"
                      type="search"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint="search"
                      placeholder="Ad veya soyadın bir kısmı"
                      value={search}
                      maxLength={80}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        if (e.target.value.trim() && (dueParam !== 'ALL' || view !== 'OPEN')) {
                          const next = new URLSearchParams(query);
                          next.set('view', 'OPEN');
                          next.set('due', 'ALL');
                          next.delete('cursor');
                          setParams(next, { replace: true });
                        }
                      }}
                    />
                  </label>
                  <label>
                    Branş
                    <select
                      name="branch"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                    >
                      <option value="">Tümü</option>
                      {catalogs.data?.branches?.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="operation-filter-actions">
                    <Button type="submit" className="directory-search-submit">
                      <Search aria-hidden="true" />
                      Ara
                    </Button>
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setTerm('');
                        setDue('ALL');
                        setBranch('');
                        const next = new URLSearchParams(query);
                        next.delete('customerId');
                        next.delete('cursor');
                        next.delete('q');
                        next.delete('branchId');
                        next.delete('policyId');
                        next.set('due', 'ALL');
                        setParams(next);
                      }}
                    >
                      Temizle
                    </Button>
                  </div>
                </fieldset>
              </form>
            </search>
            {view === 'OPEN' &&
              list.data?.canManage &&
              !term &&
              !search &&
              !!list.data.items.length && (
                <p className="operation-meta">Vadesi gelmeden de ödeme girebilirsiniz.</p>
              )}
            {view !== 'REVIEW' && (
              <details
                className="finance-filter-panel"
                open={!search.trim() || view !== 'OPEN' || dueParam !== 'ALL'}
              >
                <summary>Borç ve vade filtreleri</summary>
                <div role="group" aria-label="Tahsilat görünümü" className="finance-due">
                  {Object.entries({
                    OPEN: 'Açık borçlar',
                    COLLECTED: 'Ödenenler',
                    ALL: 'Tüm kayıtlar',
                  }).map(([code, title]) => (
                    <Button
                      key={code}
                      disabled={locked}
                      variant={view === code ? 'default' : 'ghost'}
                      aria-pressed={view === code}
                      onClick={() => {
                        const next = new URLSearchParams(query);
                        next.delete('cursor');
                        next.set('view', code);
                        next.set('due', 'ALL');
                        setParams(next);
                      }}
                    >
                      {title}
                    </Button>
                  ))}
                </div>
                {view === 'OPEN' && (
                  <div role="group" aria-label="Vade durumu" className="finance-due">
                    {Object.entries({
                      ALL: 'Tümü',
                      OVERDUE: 'Gecikenler',
                      TODAY: 'Bugün vadeli',
                      UNDATED: 'Vade belirlenmedi',
                    }).map(([code, label]) => (
                      <Button
                        key={code}
                        type="button"
                        aria-pressed={dueParam === code}
                        variant={dueParam === code ? 'default' : 'outline'}
                        onClick={() => {
                          const next = new URLSearchParams(query);
                          next.delete('cursor');
                          next.set('due', code);
                          setParams(next);
                        }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
              </details>
            )}
            {params.get('customerId') && !params.get('policyId') && (
              <p>
                Bu müşterinin kayıtları gösteriliyor. Tüm müşteriler için filtreleri temizleyin.
              </p>
            )}
            {params.get('policyId') && (
              <p className="operation-meta">
                Bu poliçenin alacakları gösteriliyor. Diğer poliçeler için filtreleri temizleyin.
              </p>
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
                  {params.has('cursor') &&
                    (list.error.status === 400 || list.error.status >= 500) && (
                      <Button
                        disabled={locked}
                        variant="outline"
                        onClick={() => {
                          const next = new URLSearchParams(query);
                          next.delete('cursor');
                          setParams(next);
                        }}
                      >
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
                {!!list.data.items.length && (
                  <>
                    {view !== 'REVIEW' && (
                      <details className="finance-filter-panel" open={!term}>
                        <summary>Borç özeti</summary>
                        <div
                          className="finance-figures"
                          aria-label="Filtrelenmiş kayıtların toplamı"
                        >
                          {view !== 'REVIEW' &&
                            list.data.totals.map((t) => (
                              <dl key={t.currency} className="finance-balance">
                                <div className="finance-balance-key">
                                  <dt>Kalan borç</dt>
                                  <dd>{policyMoney(t.remainingMinor, t.currency)}</dd>
                                </div>
                                <div className="finance-late">
                                  <dt>Geciken tutar</dt>
                                  <dd>{policyMoney(t.overdueMinor ?? 0, t.currency)}</dd>
                                </div>
                                {view === 'OPEN' ? (
                                  <>
                                    <div>
                                      <dt>Bugün vadeli</dt>
                                      <dd>{policyMoney(t.todayMinor ?? 0, t.currency)}</dd>
                                    </div>
                                    <div>
                                      <dt>Vade belirlenmedi</dt>
                                      <dd>{policyMoney(t.undatedMinor ?? 0, t.currency)}</dd>
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    <div>
                                      <dt>Tahsil edilen</dt>
                                      <dd>{policyMoney(t.collectedMinor, t.currency)}</dd>
                                    </div>
                                    <div>
                                      <dt>Toplam borç</dt>
                                      <dd>{policyMoney(t.amountMinor, t.currency)}</dd>
                                    </div>
                                  </>
                                )}
                              </dl>
                            ))}
                        </div>
                      </details>
                    )}
                    <div
                      className="finance-table-wrap"
                      ref={panel.table}
                      tabIndex={0}
                      role="region"
                      aria-label="Acente alacakları"
                    >
                      <table className="finance-table" role="table" aria-label="Acente alacakları">
                        <thead role="rowgroup">
                          <tr role="row">
                            <th scope="col">Müşteri / Poliçe</th>
                            <th scope="col">Durum</th>
                            <th scope="col">Kalan</th>
                            <th scope="col">Vade</th>
                            <th scope="col">Branş</th>
                            <th scope="col">Alacak</th>
                            <th scope="col">Tahsilat</th>
                            <th scope="col">İşlem</th>
                          </tr>
                        </thead>
                        <tbody role="rowgroup">
                          {list.data.items.map((r) => (
                            <FinanceRow
                              key={r.id}
                              row={r}
                              today={list.data!.today}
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
                      {view !== 'OPEN' ||
                      dueParam !== 'ALL' ||
                      branch ||
                      params.has('policyId') ||
                      params.has('customerId')
                        ? 'Bu filtrelerde alacak kaydı yok.'
                        : !list.data.canManage
                          ? 'Açık borç bulunamadı. Ödeme girişi için tahsilat yetkisi gerekir.'
                          : term
                            ? 'Eşleşme yok. Adın, soyadın veya poliçe numarasının bir kısmını deneyin.'
                            : 'Açık borç yok. Ödeme girmek için yukarıya müşteri adını yazın.'}
                    </p>
                  )}
                {list.data.canManage && list.data.matches && (
                  <div className="finance-matches">
                    {!!list.data.items.length && !!list.data.matches.policies.length && (
                      <h2>Diğer poliçeler</h2>
                    )}
                    {list.data.matches.policies.map((p) => (
                      <div key={p.policyId} className="finance-movement">
                        <div>
                          <strong>{p.customerName}</strong>
                          <small>
                            {p.branchName} · {p.policyNumber} {p.plate} · {policyDate(p.startDate)}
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
                          {p.receivableId ? 'Detayı aç' : 'Borç ve ilk ödeme'}
                        </Button>
                      </div>
                    ))}
                    {list.data.matches.customers.map((c) => (
                      <div key={c.customerId} className="finance-movement">
                        <strong>{c.customerName}</strong>
                        <span>Ödeme girilebilecek aktif poliçe görünmüyor.</span>
                        <Button variant="outline" asChild>
                          <Link to={'/customers/' + encodeURIComponent(c.customerId)}>
                            Müşteri kartı
                          </Link>
                        </Button>
                      </div>
                    ))}
                    {list.data.matches.more && (
                      <p role="status">
                        İlk 20 eşleşme gösteriliyor. Soyadı, plaka veya poliçe numarasıyla aramayı
                        daraltın.
                      </p>
                    )}
                  </div>
                )}

                <RecordPagination
                  first={
                    params.has('cursor')
                      ? () => {
                          const next = new URLSearchParams(query);
                          next.delete('cursor');
                          setParams(next);
                        }
                      : undefined
                  }
                  next={
                    list.data.nextCursor
                      ? () => {
                          const next = new URLSearchParams(query);
                          next.set('cursor', list.data!.nextCursor!);
                          setParams(next);
                        }
                      : undefined
                  }
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
function FinanceRow({
  row: r,
  today,
  canManage,
  disabled,
  onOpen,
}: {
  row: FinanceReceivable;
  today: string;
  canManage: boolean;
  disabled: boolean;
  onOpen: (event: MouseEvent<HTMLButtonElement>, quick?: boolean) => void;
}) {
  return (
    <tr role="row">
      <th scope="row" role="rowheader">
        {r.customerName}
        <small>
          {r.policyNumber}
          {r.plate && ' · ' + r.plate}
        </small>
      </th>
      <td role="cell" className="operation-row-status">
        {r.review ? <strong>{reviewLabels[r.review]}</strong> : <FinanceStatus state={r.state} />}
        {!!r.creditMinor && <small>{policyMoney(r.creditMinor, r.currency)}</small>}
      </td>
      <td role="cell" data-label="Kalan" className="finance-money operation-row-key">
        <strong>{policyMoney(r.remainingMinor, r.currency)}</strong>
      </td>
      <td role="cell" data-label="Vade">
        <div>
          {dueLabel(r.dueDate)}
          {r.state === 'OVERDUE' && (
            <small className="finance-late">
              {(Date.parse(today) - Date.parse(r.dueDate)) / 86400000} gün gecikti
            </small>
          )}
        </div>
      </td>
      <td role="cell" data-label="Branş" className="operation-row-secondary">
        {r.branchName}
      </td>
      <td role="cell" data-label="Alacak" className="finance-money operation-row-secondary">
        {policyMoney(r.amountMinor, r.currency)}
      </td>
      <td role="cell" data-label="Tahsilat" className="finance-money operation-row-secondary">
        {policyMoney(r.collectedMinor, r.currency)}
      </td>
      <td role="cell" className="operation-row-action">
        <div className="finance-row-buttons">
          {canManage && !r.review && r.remainingMinor > 0 && (
            <Button
              disabled={disabled}
              onClick={(e) => onOpen(e, true)}
              data-panel-trigger={r.id + ':collect'}
            >
              Tahsilat ekle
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
