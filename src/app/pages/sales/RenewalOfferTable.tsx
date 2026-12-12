import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SalesPriceRevision, SalesPriceRow } from '../../../shared/sales-prices';
import { Button } from '../../components/ui/button';
import { findAnadoluInsurer } from '../../lib/insurer-preference';
import { formatMoneyMinor, moneyEcho, moneyInputError } from '../../lib/monetary';
import { useCustomerResource } from '../customers/customer-resource';
import { planCompanyPrice, readOfferRows, recordCustomerChoice } from './offer-writes';
import { priceInsurersSchema, priceMinor } from './price-input';
import type { PriceRisk } from './SalesPricesSection';
import { verifyPriceCommand, type PriceAttempt } from './sales-price-write';
import { SalesWriteError } from './sales-write';

type Pending = { amountMinor: number; write?: { caseId: string; command: PriceAttempt } };
type Row = { insurerId: string; name: string; price?: SalesPriceRevision };

/** Rows beyond this many companies wait behind "Diğer şirketler" so the table stays short. */
const VISIBLE_COMPANIES = 6;
const statusLabel = {
  NOT_SHARED: 'Tutar kaydedildi',
  SHARED: 'Müşteriye iletildi',
  CUSTOMER_ACCEPTED: 'Müşteri seçti',
  ACCEPTANCE_REVOKED: 'Seçim geri alındı',
} as const;
const legacyStatus = {
  DRAFT: 'taslak',
  READY: 'hazır',
  SENT: 'iletildi',
  ACCEPTED: 'kabul edildi',
  REJECTED: 'reddedildi',
  EXPIRED: 'süresi doldu',
} as const;
const amountText = (minor: number) => formatMoneyMinor(minor, 'TRY').replace(/\s*₺$/, '');

/**
 * One comparison table for a renewal: every company is a row with its amount, its status and the
 * next step ("Müşteri bunu seçti" → "Poliçeleştir"). Several amounts are saved with one button.
 */
export function RenewalOfferTable({
  caseId,
  enabled,
  readOnly,
  canOperate,
  resolveCase,
  onRisk,
  onSaved,
  onIssue,
  refreshKey,
}: {
  caseId?: string;
  enabled: boolean;
  readOnly: boolean;
  canOperate: () => boolean;
  resolveCase: () => Promise<{ id: string; version: number }>;
  onRisk: (risk: PriceRisk) => void;
  onSaved: (caseId: string) => void;
  onIssue?: (price: SalesPriceRevision) => void;
  refreshKey?: number;
}) {
  const id = useId();
  const [rows, setRows] = useState<SalesPriceRow[]>([]),
    [canManage, setCanManage] = useState(true),
    [loading, setLoading] = useState(false),
    [loadError, setLoadError] = useState(false),
    [drafts, setDrafts] = useState<Record<string, string>>({}),
    [pending, setPending] = useState<Record<string, Pending>>({}),
    [busy, setBusy] = useState(false),
    [choosing, setChoosing] = useState(''),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [showAll, setShowAll] = useState(false),
    [reads, setReads] = useState(0);
  const live = useRef(true),
    saving = useRef(false),
    feedback = useRef<HTMLParagraphElement>(null);
  const insurers = useCustomerResource(
    readOnly ? null : '/api/catalogs/insurers',
    priceInsurersSchema,
  );

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      onRisk({ dirty: false, unresolved: false });
    };
  }, [onRisk]);
  const reload = useCallback(() => setReads((value) => value + 1), []);
  useEffect(() => {
    if (!caseId) {
      setRows([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    readOfferRows(caseId, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setRows(data.items);
        setCanManage(data.canManage);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [caseId, reads, refreshKey]);

  const prices = rows.filter((row): row is SalesPriceRevision => row.source === 'PRICE_REVISION');
  const legacy = rows.filter((row) => row.source === 'QUOTE_VERSION');
  const active = insurers.data?.filter((insurer) => insurer.status === 'ACTIVE') ?? [];
  const preferred = findAnadoluInsurer(active) ?? active.find((insurer) => insurer.isDefault);
  const companies: Row[] = [];
  const add = (insurerId: string, name: string) => {
    if (!companies.some((row) => row.insurerId === insurerId))
      companies.push({
        insurerId,
        name,
        price: prices.find((price) => price.insurerId === insurerId),
      });
  };
  if (preferred) add(preferred.id, preferred.name);
  for (const price of prices) add(price.insurerId, price.insurerName);
  for (const insurer of [...active].sort((a, b) => a.name.localeCompare(b.name, 'tr')))
    add(insurer.id, insurer.name);
  const hiddenCount =
    showAll || companies.length <= VISIBLE_COMPANIES
      ? 0
      : companies.filter((row, index) => index >= VISIBLE_COMPANIES && !row.price).length;
  const visible = companies.filter(
    (row, index) =>
      showAll ||
      companies.length <= VISIBLE_COMPANIES ||
      index < VISIBLE_COMPANIES ||
      !!row.price ||
      !!drafts[row.insurerId],
  );

  const changed = companies.filter((row) => {
    const text = drafts[row.insurerId]?.trim();
    if (!text) return false;
    const minor = priceMinor(text);
    return minor === null || minor !== row.price?.amountMinor;
  });
  const dirty = changed.length > 0;
  // An uncertain save keeps the screen guarded but never blocks retrying it with the same button.
  const unresolved = busy || !!choosing || Object.keys(pending).length > 0;
  const locked = busy || !!choosing;
  const writable = enabled && !readOnly && canManage;
  useEffect(() => onRisk({ dirty, unresolved }), [dirty, unresolved, onRisk]);
  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  async function saveAll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || !writable || !canOperate()) return;
    const invalid = changed.find((row) => priceMinor(drafts[row.insurerId]!) === null);
    if (invalid) {
      setError(`${invalid.name}: ${moneyInputError(drafts[invalid.insurerId]!)}`);
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    let savedCount = 0,
      savedCase: string | undefined;
    try {
      for (const row of changed) {
        const amountMinor = priceMinor(drafts[row.insurerId]!)!;
        const previous = pending[row.insurerId];
        let write = previous?.amountMinor === amountMinor ? previous.write : undefined;
        try {
          if (!write) {
            // Each company is its own write; the case version moves on after every one.
            const work = await resolveCase();
            write = await planCompanyPrice(work, row.insurerId, amountMinor);
          }
          const target = write;
          setPending((all) => ({ ...all, [row.insurerId]: { amountMinor, write: target } }));
          await verifyPriceCommand(target.caseId, target.command, (command) => {
            if (live.current)
              setPending((all) => ({
                ...all,
                [row.insurerId]: { amountMinor, write: { caseId: target.caseId, command } },
              }));
          });
          savedCount++;
          savedCase = target.caseId;
          if (!live.current) return;
          setPending(({ [row.insurerId]: _done, ...rest }) => rest);
          setDrafts(({ [row.insurerId]: _saved, ...rest }) => rest);
        } catch (cause) {
          if (!live.current) return;
          if (cause instanceof SalesWriteError && cause.definitive)
            setPending(({ [row.insurerId]: _failed, ...rest }) => rest);
          const reason = cause instanceof Error ? cause.message : 'Tutar kaydedilemedi.';
          setError(
            `${row.name} tutarı kaydedilmedi: ${reason}` +
              (savedCount ? ` Önceki ${savedCount} tutar kaydedildi.` : '') +
              ' Yazdıklarınız duruyor; "Tutarları kaydet" ile tekrar deneyin.',
          );
          return;
        }
      }
      setMessage(
        savedCount === 1 ? 'Teklif tutarı kaydedildi.' : `${savedCount} teklif tutarı kaydedildi.`,
      );
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
      if (savedCase && live.current) {
        onSaved(savedCase);
        reload();
      }
    }
  }

  async function choose(price: SalesPriceRevision, goal: 'CHOSEN' | 'REVOKED') {
    if (!caseId || locked || dirty || !canOperate()) return;
    setChoosing(price.revisionId);
    setError('');
    setMessage('');
    try {
      await recordCustomerChoice(caseId, price.revisionId, goal);
      if (!live.current) return;
      setMessage(
        goal === 'CHOSEN'
          ? `Müşteri seçimi kaydedildi: ${price.insurerName}.${onIssue ? ' "Poliçeleştir" ile devam edebilirsiniz.' : ''}`
          : `${price.insurerName} seçimi geri alındı.`,
      );
      onSaved(caseId);
      reload();
    } catch (cause) {
      if (live.current)
        setError(cause instanceof Error ? cause.message : 'Müşteri seçimi kaydedilemedi.');
    } finally {
      if (live.current) setChoosing('');
    }
  }

  const chosen = prices.filter((price) => price.eventState === 'CUSTOMER_ACCEPTED');
  return (
    <form className="renewal-offer-table" aria-labelledby={id + '-title'} onSubmit={saveAll}>
      <h3 id={id + '-title'}>Teklif tutarları</h3>
      {(insurers.loading || loading) && <p role="status">Teklifler yükleniyor…</p>}
      {(insurers.error || loadError) && (
        <div role="alert">
          <p>Teklifler okunamadı.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              insurers.reload();
              reload();
            }}
          >
            Yeniden yükle
          </Button>
        </div>
      )}
      {message && !readOnly && (
        <p role="status" data-tone="positive">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" tabIndex={-1} ref={feedback} className="customer-error">
          {error}
        </p>
      )}
      {!readOnly && !enabled && !loading && (
        <p className="renewal-offer-hint">
          Tutar girmek için bu yenilemenin açık takibi ve teklif yetkisi gerekiyor.
        </p>
      )}
      {(companies.length > 0 || legacy.length > 0) && (
        <div className="renewal-offer-table-wrap" role="region" aria-label="Şirket teklifleri">
          <table>
            <thead>
              <tr>
                <th scope="col">Sigorta şirketi</th>
                <th scope="col">Tutar (TL)</th>
                <th scope="col">Durum</th>
                <th scope="col">
                  <span className="sr-only">İşlem</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const price = row.price;
                const text = drafts[row.insurerId] ?? '';
                const echo = text.trim() ? moneyEcho(text) : null;
                const state = price ? (price.eventState ?? 'NOT_SHARED') : null;
                const inputId = `${id}-${row.insurerId}`;
                return (
                  <tr key={row.insurerId} data-state={state ?? 'EMPTY'}>
                    <th scope="row">
                      <label htmlFor={inputId}>{row.name}</label>
                    </th>
                    <td>
                      {writable ? (
                        <>
                          <input
                            id={inputId}
                            inputMode="decimal"
                            maxLength={24}
                            value={text}
                            placeholder={price ? amountText(price.amountMinor) : 'Tutar'}
                            aria-describedby={inputId + '-echo'}
                            disabled={locked || !canOperate()}
                            onChange={(event) => {
                              const value = event.target.value;
                              setDrafts((all) => ({ ...all, [row.insurerId]: value }));
                              setError('');
                              setMessage('');
                            }}
                          />
                          <small id={inputId + '-echo'} className="money-echo" aria-live="polite">
                            {echo
                              ? 'Kaydedilecek: ' + echo
                              : price && !text
                                ? 'Kayıtlı: ' + formatMoneyMinor(price.amountMinor, price.currency)
                                : ''}
                          </small>
                        </>
                      ) : (
                        <span id={inputId}>
                          {price ? formatMoneyMinor(price.amountMinor, price.currency) : '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      {state && (
                        <span
                          className="record-status"
                          data-tone={
                            state === 'CUSTOMER_ACCEPTED'
                              ? 'success'
                              : state === 'ACCEPTANCE_REVOKED'
                                ? 'waiting'
                                : undefined
                          }
                        >
                          {statusLabel[state]}
                        </span>
                      )}
                      {pending[row.insurerId] && !busy && (
                        <span className="record-status" data-tone="waiting">
                          Kaydı belli değil
                        </span>
                      )}
                    </td>
                    <td className="renewal-offer-row-actions">
                      {price && state === 'CUSTOMER_ACCEPTED' && onIssue && !readOnly && (
                        <Button
                          type="button"
                          disabled={locked || dirty || !canOperate()}
                          onClick={() => onIssue(price)}
                        >
                          Poliçeleştir
                        </Button>
                      )}
                      {price && state === 'CUSTOMER_ACCEPTED' && writable && (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={locked || dirty}
                          onClick={() => void choose(price, 'REVOKED')}
                        >
                          Seçimi geri al
                        </Button>
                      )}
                      {price && state !== 'CUSTOMER_ACCEPTED' && writable && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={locked || dirty}
                          onClick={() => void choose(price, 'CHOSEN')}
                        >
                          {choosing === price.revisionId ? 'Kaydediliyor…' : 'Müşteri bunu seçti'}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {legacy.map((row) => (
                <tr key={'legacy:' + row.quoteId} data-state="LEGACY">
                  <th scope="row">{row.insurerName}</th>
                  <td>{formatMoneyMinor(row.amountMinor, row.currency)}</td>
                  <td>
                    <span className="record-status">
                      Geçmiş kayıt · {legacyStatus[row.quoteStatus]}
                    </span>
                  </td>
                  <td className="renewal-offer-row-actions">
                    <small>Eski teklif modeli; yalnız görüntülenir.</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hiddenCount > 0 && (
        <Button type="button" variant="ghost" onClick={() => setShowAll(true)}>
          Diğer şirketler ({hiddenCount})
        </Button>
      )}
      {writable && (
        <div className="renewal-offer-actions">
          {dirty && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDrafts({});
                setError('');
              }}
            >
              Vazgeç
            </Button>
          )}
          <Button type="submit" disabled={!dirty || locked}>
            {busy ? 'Kaydediliyor…' : changed.length > 1 ? 'Tutarları kaydet' : 'Tutarı kaydet'}
          </Button>
        </div>
      )}
      {onIssue && !readOnly && prices.length > 0 && !chosen.length && (
        <p className="renewal-offer-hint">
          Müşteri bir teklifi kabul ettiğinde satırdaki &quot;Müşteri bunu seçti&quot; düğmesine
          basın; ardından aynı satırdan poliçeleştirebilirsiniz.
        </p>
      )}
    </form>
  );
}
