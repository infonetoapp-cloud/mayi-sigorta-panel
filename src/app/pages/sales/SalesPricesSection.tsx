import { SalesPriceEventsPanel } from './SalesPriceEventsPanel';
import { recordCustomerChoice } from './offer-writes';
import { salesPriceEventLabels } from '../../../shared/sales-price-events';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  salesPricePageSchema,
  salesPriceHistorySchema,
  salesPriceCreateSchema,
  salesPriceReviseSchema,
  type SalesPriceRevision,
} from '../../../shared/sales-prices';
import type { SalesCaseDto } from '../../../shared/sales';
import { Button } from '../../components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/ui/card';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { useCustomerResource, readCustomerResource } from '../customers/customer-resource';
import { SalesWriteError } from './sales-write';
import { verifyPriceCommand, type PriceAttempt } from './sales-price-write';
import { restoreWorkspaceOffset } from '../../components/layout/workspace-scroll';
import { formatMoneyMinor, moneyEcho, moneyInputError } from '../../lib/monetary';
import { priceInsurersSchema, priceMinor } from './price-input';
import { OfferAmountForm } from './OfferAmountForm';
export { priceMinor } from './price-input';
export type PriceRisk = { dirty: boolean; unresolved: boolean };
type Draft = { price: SalesPriceRevision | null; caseVersion: number };
const formatAmount = (minor: number) => {
  const value = BigInt(minor);
  return `${value / 100n},${String(value % 100n).padStart(2, '0')}`;
};
const when = (value: string) =>
  new Intl.DateTimeFormat('tr-TR', {
    timeZone: 'Europe/Istanbul',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
const date = (value: string) =>
  new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium' }).format(
    new Date(value + 'T12:00:00Z'),
  );
const ignoreEventRisk = () => {};
const quoteStatus = {
  DRAFT: 'Taslak',
  READY: 'Hazır',
  SENT: 'İletildi',
  ACCEPTED: 'Kabul edildi',
  REJECTED: 'Reddedildi',
  EXPIRED: 'Geçerliliği doldu',
};
function History({
  caseId,
  price,
  onClose,
}: {
  caseId: string;
  price: SalesPriceRevision;
  onClose: () => void;
}) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [eventRevision, setEventRevision] = useState<SalesPriceRevision | null>(null);
  const read = useCustomerResource<unknown>(
    `/api/sales-cases/${encodeURIComponent(caseId)}/prices/${encodeURIComponent(price.priceId)}/history?limit=20${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
  );
  const decoded = salesPriceHistorySchema.safeParse(read.data);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="sales-price-history" aria-label={`${price.insurerName} fiyat geçmişi`}>
      <div className="customer-form-actions">
        <h3 ref={heading} tabIndex={-1}>
          {price.insurerName} · Fiyat geçmişi
        </h3>
        <Button variant="outline" onClick={onClose}>
          Geçmişi kapat
        </Button>
      </div>
      {read.loading && <p role="status">Fiyat geçmişi yükleniyor…</p>}
      {(read.error || (!read.loading && !decoded.success)) && (
        <div role="alert">
          <p>Geçmiş okunamadı. Kayıtlar değiştirilmedi.</p>
          <Button onClick={read.reload} variant="outline">
            Geçmişi yeniden yükle
          </Button>
          {cursor && (
            <Button variant="outline" onClick={() => setCursor(null)}>
              Geçmişin ilk sayfası
            </Button>
          )}
        </div>
      )}
      {eventRevision && (
        <SalesPriceEventsPanel
          key={eventRevision.revisionId}
          caseId={caseId}
          price={eventRevision}
          canWrite={false}
          canOperate={() => false}
          onRisk={ignoreEventRisk}
          onChanged={ignoreEventRisk}
          onClose={() => setEventRevision(null)}
        />
      )}
      {decoded.success && (
        <>
          <ol className="sales-price-revisions">
            {decoded.data.revisions.map((v) => (
              <li key={v.revisionId}>
                <strong>{formatMoneyMinor(v.amountMinor, v.currency)}</strong>
                <span>{when(v.createdAt)}</span>
                <Button variant="outline" onClick={() => setEventRevision(v)}>
                  Bu fiyatın durum geçmişi
                </Button>
                {v.termsNote && <p>{v.termsNote}</p>}
                {v.offeredPeriod && (
                  <p>
                    Teklif dönemi: {date(v.offeredPeriod.startDate)} –{' '}
                    {date(v.offeredPeriod.endDate)}
                  </p>
                )}
              </li>
            ))}
          </ol>
          <div className="customer-form-actions">
            <Button variant="outline" disabled={!cursor} onClick={() => setCursor(null)}>
              Geçmişin ilk sayfası
            </Button>
            <Button
              variant="outline"
              disabled={!decoded.data.nextCursor}
              onClick={() => setCursor(decoded.data.nextCursor)}
            >
              Önceki fiyatlar
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
export function SalesPricesSection({
  caseId,
  caseVersion,
  active = true,
  canOperate = () => true,
  onRisk,
  onChanged,
  onAvailability,
  onIssue,
  renewalHistory = false,
  quickEntry = false,
  historyOnly = false,
  customerId,
  recordName,
  guardNavigation = true,
}: {
  caseId: string;
  caseVersion: number | null;
  active?: boolean;
  canOperate?: () => boolean;
  onRisk?: (r: PriceRisk) => void;
  onChanged?: () => void;
  onAvailability?: (caseId: string, writable: boolean) => void;
  onIssue?: (revisionId: string) => void;
  renewalHistory?: boolean;
  quickEntry?: boolean;
  historyOnly?: boolean;
  customerId?: string;
  recordName?: string;
  guardNavigation?: boolean;
}) {
  const base = `/api/sales-cases/${encodeURIComponent(caseId)}`;
  const tableId = useId(),
    formId = useId();
  const [cursor, setCursor] = useState<string | null>(null),
    [draft, setDraft] = useState<Draft | null>(null),
    [history, setHistory] = useState<SalesPriceRevision | null>(null);
  const [eventPrice, setEventPrice] = useState<SalesPriceRevision | null>(null);
  const [eventRisk, setEventRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const eventBlocked = eventRisk.dirty || eventRisk.unresolved;
  const [quickRisk, setQuickRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const [choosing, setChoosing] = useState(false);
  const [insurerChoice, setInsurerChoice] = useState<string | null>(null),
    [amount, setAmount] = useState(''),
    [currency, setCurrency] = useState('TRY'),
    [terms, setTerms] = useState(''),
    [start, setStart] = useState(''),
    [end, setEnd] = useState('');
  const [pending, setPending] = useState<PriceAttempt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState(false),
    [message, setMessage] = useState('');
  const read = useCustomerResource<unknown>(
      active
        ? `${base}/prices?limit=20${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`
        : null,
    ),
    page = salesPricePageSchema.safeParse(read.data);
  const catalogs = useCustomerResource<unknown>(
      draft && !draft.price ? '/api/catalogs/insurers' : null,
    ),
    insurers = priceInsurersSchema.safeParse(catalogs.data);
  const activeInsurers = insurers.success
    ? insurers.data.filter(({ status }) => status === 'ACTIVE')
    : [];
  const defaultInsurer = activeInsurers.find(({ isDefault }) => isDefault);
  const insurer = insurerChoice ?? defaultInsurer?.id ?? '';
  const priceCompany = activeInsurers.find(({ id }) => id === insurer)?.name;
  const currencyLabel = currency === 'TRY' ? 'TL' : currency;
  const insurerField = (
    <>
      <label htmlFor={formId + '-insurer'}>Sigorta şirketi (zorunlu)</label>
      <select
        id={formId + '-insurer'}
        name="insurerId"
        required
        value={insurer}
        onChange={(e) => setInsurerChoice(e.target.value)}
      >
        <option value="" disabled>
          Şirket seçin
        </option>
        {activeInsurers.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
            {i.isDefault ? ' (Varsayılan)' : ''}
          </option>
        ))}
      </select>
    </>
  );
  const saving = useRef(false),
    live = useRef(true),
    errorRef = useRef<HTMLParagraphElement>(null),
    formHeading = useRef<HTMLHeadingElement>(null);
  const listRegion = useRef<HTMLDivElement>(null);
  const priceTitle = useRef<HTMLSpanElement>(null);
  const origin = useRef<{ action: string; top: number } | null>(null);
  const panelOpen = !!(draft || history || eventPrice);
  const locked = busy || !!pending || choosing;
  const writable = !historyOnly && caseVersion !== null && page.success && page.data.canManage;
  const quickBlocked = quickRisk.dirty || quickRisk.unresolved;
  const dirty = !!draft || eventRisk.dirty || quickRisk.dirty;
  const unresolved = locked || eventRisk.unresolved || quickRisk.unresolved;
  const recordedOffers = historyOnly || renewalHistory || quickEntry;
  const [addingOffer, setAddingOffer] = useState(false);
  const hasOffers = page.success && page.data.items.length > 0;
  const showAmountForm = !historyOnly && (addingOffer || quickBlocked || (!hasOffers && writable));
  function closePriceEditor() {
    if (locked || eventBlocked) return;
    setDraft(null);
    setError('');
    setConflict(false);
  }
  async function resolveCase() {
    const fresh = await readCustomerResource<SalesCaseDto>(base);
    if (fresh.id !== caseId || !Number.isSafeInteger(fresh.version) || fresh.version < 1)
      throw new SalesWriteError(400, 'CASE_MISMATCH', 'Teklif çalışması doğrulanamadı.');
    return fresh;
  }
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    onRisk?.({ dirty, unresolved });
  }, [dirty, unresolved, onRisk]);
  useEffect(() => {
    onAvailability?.(caseId, writable);
  }, [caseId, writable, onAvailability]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (draft) formHeading.current?.focus();
  }, [draft]);
  useEffect(() => {
    if (panelOpen || read.loading || !origin.current) return;
    const frame = requestAnimationFrame(() => {
      const position = origin.current;
      if (!position) return;
      origin.current = null;
      const target =
        Array.from(
          listRegion.current?.querySelectorAll<HTMLButtonElement>('[data-price-action]') ?? [],
        ).find((button) => !button.disabled && button.dataset.priceAction === position.action) ??
        priceTitle.current;
      if (target) {
        target.focus({ preventScroll: true });
        restoreWorkspaceOffset(target, position.top);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [panelOpen, read.loading]);
  function rememberAction(button: HTMLButtonElement) {
    if (button.dataset.priceAction)
      origin.current = {
        action: button.dataset.priceAction,
        top: button.getBoundingClientRect().top,
      };
  }
  async function chooseOffer(row: SalesPriceRevision) {
    if (!writable || !onIssue || saving.current || dirty || unresolved || !canOperate()) return;
    saving.current = true;
    setChoosing(true);
    setError('');
    setMessage('');
    try {
      await recordCustomerChoice(caseId, row.revisionId, 'CHOSEN');
      if (!live.current) return;
      setMessage(row.insurerName + ' seçildi. Poliçe bilgilerine geçebilirsiniz.');
      read.reload();
      onChanged?.();
    } catch (cause) {
      if (live.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Müşteri seçimi doğrulanamadı. Teklifleri yenileyin.',
        );
    } finally {
      saving.current = false;
      if (live.current) setChoosing(false);
    }
  }
  function open(price: SalesPriceRevision | null) {
    if (
      caseVersion === null ||
      locked ||
      eventBlocked ||
      quickBlocked ||
      !canOperate() ||
      !page.success ||
      !page.data.canManage
    )
      return;
    setDraft({ price, caseVersion });
    setInsurerChoice(price?.insurerId ?? null);
    setAmount(price ? formatAmount(price.amountMinor) : '');
    setCurrency(price?.currency ?? 'TRY');
    setTerms(price?.termsNote ?? '');
    setStart(price?.offeredPeriod?.startDate ?? '');
    setEnd(price?.offeredPeriod?.endDate ?? '');
    setError('');
    setMessage('');
    setConflict(false);
    setHistory(null);
    setEventPrice(null);
  }
  async function verify(a: PriceAttempt) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await verifyPriceCommand(caseId, a, (accepted) => {
        if (live.current) setPending(accepted);
      });
      if (live.current) {
        setPending(null);
        setDraft(null);
        setCursor(null);
        setConflict(false);
        setMessage('Şirket fiyatı kaydedildi.');
        read.reload();
        onChanged?.();
      }
    } catch (e) {
      if (live.current) {
        if (e instanceof SalesWriteError && e.definitive) {
          setPending(null);
          if (e.status === 409) setConflict(true);
        }
        setError(e instanceof Error ? e.message : 'Fiyat doğrulanamadı.');
      }
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!draft || locked || conflict || !canOperate()) return;
    const minor = priceMinor(amount);
    if (minor === null) {
      setError(moneyInputError(amount));
      return;
    }
    const common = {
      expectedCaseVersion: draft.caseVersion,
      amountMinor: minor,
      currency,
      termsNote: terms.trim() || null,
      offeredPeriod: start || end ? { startDate: start, endDate: end } : null,
    };
    const command = draft.price
      ? { ...common, expectedPriceVersion: draft.price.priceVersion }
      : { ...common, insurerId: insurer };
    const checked = (draft.price ? salesPriceReviseSchema : salesPriceCreateSchema).safeParse(
      command,
    );
    if (!checked.success) {
      setError('Şirketi, para birimini ve varsa teklif döneminin iki tarihini kontrol edin.');
      return;
    }
    const a = {
      body: JSON.stringify(checked.data),
      key: crypto.randomUUID(),
      priceId: draft.price?.priceId ?? null,
    };
    setPending(a);
    void verify(a);
  }
  async function refreshDraft() {
    if (!draft || locked) return;
    setError('');
    setBusy(true);
    try {
      const fresh = await readCustomerResource<SalesCaseDto>(base);
      const latest = salesPricePageSchema.parse(
        await readCustomerResource(`${base}/prices?limit=20`),
      );
      if (fresh.id !== caseId || !Number.isSafeInteger(fresh.version) || !latest.canManage)
        throw Error('Fiyat güncelleme erişimi doğrulanamadı.');
      let price = draft.price;
      if (price) {
        const found = latest.items.find(
          (v) => v.source === 'PRICE_REVISION' && v.priceId === price!.priceId,
        );
        if (!found || found.source !== 'PRICE_REVISION')
          throw Error(
            'Fiyat bu sayfada bulunamadı. Formu kapatıp fiyatı güncel listeden yeniden seçin.',
          );
        price = found;
      }
      setDraft({ price, caseVersion: fresh.version });
      setConflict(false);
      read.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Güncel fiyat okunamadı.');
    } finally {
      setBusy(false);
    }
  }
  // Start reading prices while the renewal checks the case. Keep them hidden until it succeeds.
  if (caseVersion === null) return null;
  return (
    <>
      {quickEntry && (
        <div hidden={panelOpen} className="sales-price-entry">
          {hasOffers && writable && (
            <Button
              type="button"
              variant="outline"
              aria-expanded={addingOffer}
              aria-controls={formId + '-amount'}
              disabled={locked || quickBlocked || eventBlocked || !canOperate()}
              onClick={() => {
                setMessage('');
                setAddingOffer(!addingOffer);
              }}
            >
              {addingOffer ? 'Tutar girişini kapat' : 'Yeni teklif tutarı gir'}
            </Button>
          )}
          <div id={formId + '-amount'} hidden={!showAmountForm}>
            {showAmountForm && (
              <OfferAmountForm
                enabled={writable}
                customerId={customerId}
                canOperate={() => !draft && !locked && !eventBlocked && canOperate()}
                resolveCase={resolveCase}
                onRisk={setQuickRisk}
                onSaved={() => {
                  setQuickRisk({ dirty: false, unresolved: false });
                  setAddingOffer(false);
                  setMessage('Teklif tutarı kaydedildi.');
                  setCursor(null);
                  read.reload();
                  onChanged?.();
                }}
              />
            )}
          </div>
        </div>
      )}
      <Card className="sales-prices">
        <CardHeader>
          <CardTitle>
            <span id={tableId} ref={priceTitle} tabIndex={-1}>
              {recordedOffers ? 'Kayıtlı teklifler' : 'Şirket fiyatları'}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {guardNavigation && (
            <CustomerNumberGuard
              protectSearch
              dirty={dirty}
              unresolved={unresolved}
              label="Şirket fiyatı"
            />
          )}
          {!panelOpen && !recordedOffers && (
            <p>Aldığınız fiyatı elle girin. Güncellemeler geçmişte saklanır.</p>
          )}
          {message && (
            <p role="status" className="sales-price-success">
              {message}
            </p>
          )}
          {read.loading && (
            <p role="status">
              {recordedOffers ? 'Kayıtlı teklifler yükleniyor…' : 'Şirket fiyatları yükleniyor…'}
            </p>
          )}
          {(read.error || (!read.loading && active && !page.success)) && (
            <div role="alert">
              <p>
                {recordedOffers
                  ? 'Kayıtlı teklifler okunamadı.'
                  : 'Şirket fiyatları okunamadı. Kayıtlar değiştirilmedi.'}
              </p>
              <Button variant="outline" disabled={locked || eventBlocked} onClick={read.reload}>
                Fiyatları yeniden yükle
              </Button>
              {cursor && (
                <Button
                  variant="outline"
                  disabled={locked || eventBlocked}
                  onClick={() => setCursor(null)}
                >
                  İlk sayfaya dön
                </Button>
              )}
            </div>
          )}
          {error && (
            <p role="alert" tabIndex={-1} ref={errorRef} className="customer-error">
              {error}
            </p>
          )}
          {pending && (
            <div className="policy-lifecycle-summary">
              <p>Fiyat kaydı doğrulanana kadar bilgiler korunuyor.</p>
              <Button disabled={busy} onClick={() => void verify(pending)}>
                {pending.result ? 'Kayıtlı fiyatı doğrula' : 'Aynı fiyat kaydını tekrar kontrol et'}
              </Button>
            </div>
          )}
          {busy && <p role="status">Fiyat kaydı kontrol ediliyor…</p>}
          {choosing && <p role="status">Müşteri seçimi kaydediliyor…</p>}
          {page.success && (
            <div ref={listRegion} hidden={panelOpen}>
              {!recordedOffers && (
                <div className="customer-form-actions">
                  {!draft && writable && (
                    <Button
                      disabled={locked || eventBlocked || !canOperate()}
                      data-price-action="new"
                      onClick={(event) => {
                        rememberAction(event.currentTarget);
                        open(null);
                      }}
                    >
                      Fiyat gir
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    disabled={!!draft || locked || eventBlocked}
                    onClick={read.reload}
                  >
                    Fiyatları yenile
                  </Button>
                </div>
              )}
              {quickEntry && writable && (
                <details className="sales-price-extra-actions">
                  <summary>Diğer teklif işlemleri</summary>
                  <Button
                    variant="outline"
                    disabled={locked || eventBlocked || quickBlocked || !canOperate()}
                    data-price-action="new"
                    onClick={(event) => {
                      rememberAction(event.currentTarget);
                      open(null);
                    }}
                  >
                    Ayrıntılı teklif kaydı
                  </Button>
                </details>
              )}
              {!page.data.items.length && (
                <p>
                  {recordedOffers ? 'Henüz teklif kaydı yok.' : 'Henüz şirket fiyatı girilmedi.'}
                </p>
              )}
              {!!page.data.items.length && (
                <div
                  className="sales-price-table-wrap"
                  role="region"
                  aria-labelledby={tableId}
                  tabIndex={0}
                >
                  <table className="sales-price-table" role="table">
                    <caption className="sr-only">Sigorta şirketlerinin kayıtlı fiyatları</caption>
                    <thead>
                      <tr>
                        <th scope="col">Sigorta şirketi</th>
                        <th scope="col">{renewalHistory ? 'Teklif tutarı' : 'Fiyat'}</th>
                        {!renewalHistory && (
                          <>
                            <th scope="col">Bilgi</th>
                            <th scope="col">İşlem</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {page.data.items.map((row) =>
                        renewalHistory ? (
                          <tr
                            key={
                              row.source === 'PRICE_REVISION'
                                ? 'price:' + row.priceId
                                : 'quote:' + row.quoteId
                            }
                          >
                            <th scope="row">
                              <strong>{row.insurerName}</strong>
                            </th>
                            <td data-label="Teklif tutarı">
                              <div className="renewal-price-row">
                                <strong>{formatMoneyMinor(row.amountMinor, row.currency)}</strong>
                                {row.source === 'PRICE_REVISION' && (
                                  <div className="sales-price-actions">
                                    {writable && (
                                      <Button
                                        variant="outline"
                                        disabled={
                                          !!draft || locked || eventBlocked || !canOperate()
                                        }
                                        data-price-action={row.priceId + ':edit'}
                                        onClick={(event) => {
                                          rememberAction(event.currentTarget);
                                          open(row);
                                        }}
                                      >
                                        Fiyatı güncelle
                                      </Button>
                                    )}
                                    <details className="sales-price-extra-actions">
                                      <summary>Teklif ayrıntıları</summary>
                                      {row.eventState && row.eventState !== 'NOT_SHARED' && (
                                        <p>{salesPriceEventLabels[row.eventState]}</p>
                                      )}
                                      <Button
                                        variant="outline"
                                        disabled={locked || eventBlocked}
                                        data-price-action={row.priceId + ':history'}
                                        onClick={(event) => {
                                          rememberAction(event.currentTarget);
                                          setHistory(row);
                                        }}
                                      >
                                        Fiyat geçmişi
                                      </Button>
                                      <Button
                                        variant="outline"
                                        disabled={!!draft || locked || eventBlocked}
                                        data-price-action={row.priceId + ':events'}
                                        onClick={(event) => {
                                          rememberAction(event.currentTarget);
                                          setEventPrice(row);
                                          setHistory(null);
                                        }}
                                      >
                                        Durum kaydı
                                      </Button>
                                    </details>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        ) : (
                          <tr
                            role="row"
                            key={
                              row.source === 'PRICE_REVISION'
                                ? `price:${row.priceId}`
                                : `quote:${row.quoteId}`
                            }
                          >
                            <th scope="row" role="rowheader">
                              <strong>{row.insurerName}</strong>
                              <span className="sales-price-source">
                                {row.source === 'PRICE_REVISION' ? 'Fiyat kaydı' : 'Kayıtlı teklif'}
                              </span>
                            </th>
                            <td role="cell" data-label="Fiyat" className="sales-price-value">
                              <strong className="sales-price-amount">
                                {formatMoneyMinor(row.amountMinor, row.currency)}
                              </strong>
                            </td>
                            <td
                              role="cell"
                              data-label="Durum ve koşullar"
                              className="sales-price-information"
                            >
                              {row.source === 'QUOTE_VERSION' ? (
                                <span
                                  className="record-status"
                                  data-tone={
                                    row.quoteStatus === 'ACCEPTED'
                                      ? 'success'
                                      : row.quoteStatus === 'REJECTED'
                                        ? 'danger'
                                        : undefined
                                  }
                                >
                                  {quoteStatus[row.quoteStatus]}
                                </span>
                              ) : (
                                <>
                                  <span
                                    className="record-status"
                                    data-tone={
                                      row.eventState === 'CUSTOMER_ACCEPTED'
                                        ? 'success'
                                        : row.eventState === 'ACCEPTANCE_REVOKED'
                                          ? 'waiting'
                                          : undefined
                                    }
                                  >
                                    {row.eventState && row.eventState !== 'NOT_SHARED'
                                      ? salesPriceEventLabels[row.eventState]
                                      : 'Kaydedildi'}
                                  </span>
                                  <small className="sales-price-source">
                                    Fiyat kaydı: {when(row.createdAt)}
                                  </small>
                                </>
                              )}
                              {row.termsNote && <p>{row.termsNote}</p>}
                              {row.source === 'PRICE_REVISION' && row.offeredPeriod && (
                                <p>
                                  {date(row.offeredPeriod.startDate)} –{' '}
                                  {date(row.offeredPeriod.endDate)}
                                </p>
                              )}
                            </td>
                            <td role="cell" data-label="İşlem" className="sales-price-controls">
                              <div className="sales-price-actions">
                                {row.source === 'PRICE_REVISION' ? (
                                  <>
                                    {onIssue &&
                                      (row.eventState === 'CUSTOMER_ACCEPTED' ? (
                                        <Button
                                          type="button"
                                          data-price-action={row.priceId + ':choose'}
                                          disabled={dirty || unresolved || !canOperate()}
                                          onClick={() => onIssue(row.revisionId)}
                                        >
                                          Poliçeleştir
                                        </Button>
                                      ) : (
                                        writable && (
                                          <Button
                                            type="button"
                                            variant="outline"
                                            data-price-action={row.priceId + ':choose'}
                                            disabled={dirty || unresolved || !canOperate()}
                                            onClick={(event) => {
                                              rememberAction(event.currentTarget);
                                              void chooseOffer(row);
                                            }}
                                          >
                                            Müşteri bunu seçti
                                          </Button>
                                        )
                                      ))}
                                    {writable && (
                                      <Button
                                        variant="outline"
                                        disabled={
                                          !!draft ||
                                          locked ||
                                          eventBlocked ||
                                          quickBlocked ||
                                          !canOperate()
                                        }
                                        data-price-action={row.priceId + ':edit'}
                                        onClick={(event) => {
                                          rememberAction(event.currentTarget);
                                          open(row);
                                        }}
                                      >
                                        Fiyatı güncelle
                                      </Button>
                                    )}
                                    <Button
                                      variant="outline"
                                      disabled={locked || eventBlocked}
                                      data-price-action={row.priceId + ':history'}
                                      onClick={(event) => {
                                        rememberAction(event.currentTarget);
                                        setHistory(row);
                                      }}
                                    >
                                      Fiyat geçmişi
                                    </Button>
                                    <details className="sales-price-extra-actions">
                                      <summary>Diğer işlemler</summary>
                                      <Button
                                        variant="outline"
                                        disabled={!!draft || locked || eventBlocked}
                                        data-price-action={row.priceId + ':events'}
                                        onClick={(event) => {
                                          rememberAction(event.currentTarget);
                                          setEventPrice(row);
                                          setHistory(null);
                                        }}
                                      >
                                        Durum kaydı
                                      </Button>
                                    </details>
                                  </>
                                ) : (
                                  <span>Kayıtlı teklifin onay ve poliçe bağlantısı korunur.</span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              {(cursor || page.data.hasMore) && (
                <div className="customer-form-actions">
                  <Button
                    variant="outline"
                    disabled={!cursor || !!draft || locked || eventBlocked}
                    onClick={() => setCursor(null)}
                  >
                    Fiyatların ilk sayfası
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!page.data.nextCursor || !!draft || locked || eventBlocked}
                    onClick={() => setCursor(page.data.nextCursor)}
                  >
                    {recordedOffers ? 'Sonraki teklifler' : 'Diğer şirket fiyatları'}
                  </Button>
                </div>
              )}
            </div>
          )}
          {draft && (
            <RecordEditorLayout
              id={formId + '-heading'}
              title={draft.price ? 'Teklif tutarını düzelt' : 'Teklif tutarı'}
              titleRef={formHeading}
              back="Tekliflere dön"
              onBack={closePriceEditor}
              locked={locked || eventBlocked}
              context={
                <>
                  <p>{recordName ?? 'Teklif çalışması'}</p>
                  {draft.price && (
                    <p>
                      {draft.price.insurerName} ·{' '}
                      {formatMoneyMinor(draft.price.amountMinor, draft.price.currency)}
                    </p>
                  )}
                </>
              }
            >
              <form
                className="customer-edit-form sales-case-form sales-price-form"
                aria-label={draft.price ? 'Şirket fiyatını güncelle' : 'Fiyat gir'}
                action={
                  draft.price
                    ? `${base}/prices/${encodeURIComponent(draft.price.priceId)}/revisions`
                    : `${base}/prices`
                }
                method="post"
                onSubmit={submit}
              >
                {conflict && (
                  <div className="policy-lifecycle-summary">
                    <p>
                      Başka bir işlem çalışma veya fiyatı değiştirmiş. Girdiğiniz tutar korunuyor.
                    </p>
                    <Button
                      variant="outline"
                      disabled={locked || eventBlocked}
                      onClick={() => void refreshDraft()}
                    >
                      Taslağı koru, güncel fiyatı kontrol et
                    </Button>
                  </div>
                )}
                <fieldset disabled={locked || conflict}>
                  <legend className="sr-only">Fiyat bilgileri</legend>
                  {priceCompany && !draft.price && (
                    <p className="sales-price-default">
                      {priceCompany} · {currencyLabel}
                    </p>
                  )}
                  {!draft.price && (
                    <>
                      {catalogs.loading && <p role="status">Sigorta şirketleri yükleniyor…</p>}
                      {catalogs.error && (
                        <p role="alert">
                          Şirketler okunamadı.{' '}
                          <Button variant="outline" onClick={catalogs.reload}>
                            Şirketleri yeniden yükle
                          </Button>
                        </p>
                      )}
                      {!defaultInsurer && !catalogs.loading && insurerField}
                    </>
                  )}
                  <div className="sales-price-amount-field">
                    <label htmlFor={formId + '-amount'}>Fiyat (zorunlu)</label>
                    <input
                      id={formId + '-amount'}
                      name="amount"
                      type="text"
                      inputMode="decimal"
                      required
                      maxLength={24}
                      value={amount}
                      aria-describedby={formId + '-hint'}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        setError('');
                      }}
                    />
                    <small id={formId + '-hint'} aria-live="polite">
                      {moneyEcho(amount, currency)
                        ? 'Kaydedilecek: ' + moneyEcho(amount, currency)
                        : 'Örnek: 12500 veya 12.500,50'}
                    </small>
                  </div>
                  <details>
                    <summary>Fiyat ayrıntıları</summary>
                    {!draft.price && defaultInsurer && insurerField}
                    <label htmlFor={formId + '-currency'}>Para birimi</label>
                    <select
                      id={formId + '-currency'}
                      name="currency"
                      required
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                    >
                      {[...new Set(['TRY', 'USD', 'EUR', currency])].map((c) => (
                        <option key={c} value={c}>
                          {c === 'TRY' ? 'TL' : c}
                        </option>
                      ))}
                    </select>
                    <label htmlFor={formId + '-terms'}>Kısa koşul notu</label>
                    <textarea
                      id={formId + '-terms'}
                      name="termsNote"
                      maxLength={1000}
                      rows={3}
                      value={terms}
                      onChange={(e) => setTerms(e.target.value)}
                    />
                    <div className="sales-price-money-fields">
                      <div>
                        <label htmlFor={formId + '-start'}>Teklif dönemi başlangıcı</label>
                        <input
                          id={formId + '-start'}
                          name="startDate"
                          type="date"
                          value={start}
                          onChange={(e) => setStart(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor={formId + '-end'}>Teklif dönemi bitişi</label>
                        <input
                          id={formId + '-end'}
                          name="endDate"
                          type="date"
                          value={end}
                          onChange={(e) => setEnd(e.target.value)}
                        />
                      </div>
                    </div>
                    <small>
                      Yalnız şirket teklifinde farklı bir dönem belirtilmişse iki tarihi birlikte
                      girin.
                    </small>
                  </details>
                </fieldset>
                <div className="customer-form-actions record-editor-actions">
                  <Button type="submit" disabled={locked || conflict || (!draft.price && !insurer)}>
                    Fiyatı kaydet
                  </Button>
                  <Button
                    variant="outline"
                    disabled={locked || eventBlocked}
                    onClick={closePriceEditor}
                  >
                    Vazgeç
                  </Button>
                </div>
              </form>
            </RecordEditorLayout>
          )}
          {eventPrice && (
            <SalesPriceEventsPanel
              key={eventPrice.revisionId}
              caseId={caseId}
              price={eventPrice}
              canWrite={writable}
              canOperate={() => !draft && !locked && !quickBlocked && canOperate()}
              onRisk={setEventRisk}
              onChanged={() => {
                onRisk?.({ dirty: false, unresolved: false });
                read.reload();
                onChanged?.();
              }}
              onClose={() => setEventPrice(null)}
            />
          )}
          {history && (
            <History
              key={history.priceId}
              caseId={caseId}
              price={history}
              onClose={() => setHistory(null)}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}
