import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  salesPriceCreateSchema,
  salesPricePageSchema,
  salesPriceReviseSchema,
} from '../../../shared/sales-prices';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { findAnadoluInsurer } from '../../lib/insurer-preference';
import { CustomerFormContext } from '../customers/CustomerFormContext';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { priceInsurersSchema, priceMinor } from './price-input';
import { moneyEcho, moneyInputError } from '../../lib/monetary';
import type { PriceRisk } from './SalesPricesSection';
import { verifyPriceCommand, type PriceAttempt } from './sales-price-write';
import { SalesWriteError } from './sales-write';

type Attempt = {
  amountMinor: number;
  insurerId: string;
  write?: { caseId: string; command: PriceAttempt };
};

async function readCompanyPrice(caseId: string, insurerId: string) {
  const base = `/api/sales-cases/${encodeURIComponent(caseId)}/prices?limit=50`;
  let cursor: string | null = null;
  do {
    const page: ReturnType<typeof salesPricePageSchema.parse> = await readCustomerResource(
      cursor ? base + '&cursor=' + encodeURIComponent(cursor) : base,
      undefined,
      salesPricePageSchema,
    );
    if (!page.canManage)
      throw new SalesWriteError(400, 'READ_ONLY', 'Teklif burada düzenlenemiyor.');
    for (const item of page.items)
      if (item.source === 'PRICE_REVISION' && item.insurerId === insurerId) return item;
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

export function OfferAmountForm({
  enabled,
  canOperate,
  resolveCase,
  onRisk,
  onSaved,
  onContinue,
  setup,
  customerId,
  companyRow = false,
  defaultCompany = true,
}: {
  enabled: boolean;
  canOperate: () => boolean;
  resolveCase: () => Promise<{ id: string; version: number }>;
  onRisk: (risk: PriceRisk) => void;
  onSaved: (caseId: string) => void;
  onContinue?: () => void;
  setup?: ReactNode;
  customerId?: string;
  companyRow?: boolean;
  defaultCompany?: boolean;
}) {
  const id = useId();
  const [choice, setChoice] = useState(''),
    [amount, setAmount] = useState(''),
    [pending, setPending] = useState<Attempt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState('');
  const live = useRef(true),
    saving = useRef(false);
  const insurers = useCustomerResource(
    enabled ? '/api/catalogs/insurers' : null,
    priceInsurersSchema,
  );
  const active = insurers.data?.filter((insurer) => insurer.status === 'ACTIVE') ?? [];
  const preferred = defaultCompany
    ? (findAnadoluInsurer(active) ?? active.find((insurer) => insurer.isDefault))
    : undefined;
  const selected = active.find((insurer) => insurer.id === (choice || preferred?.id));
  const dirty = amount !== '';
  const locked = busy || pending !== null;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      onRisk({ dirty: false, unresolved: false });
    };
  }, [onRisk]);
  useEffect(() => onRisk({ dirty, unresolved: locked }), [dirty, locked, onRisk]);

  async function save(attempt: Attempt) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setPending(attempt);
    setError('');
    setSaved('');
    try {
      let write = attempt.write;
      if (!write) {
        const work = await resolveCase();
        if (!live.current) return;
        const previous = await readCompanyPrice(work.id, attempt.insurerId);
        if (!live.current) return;
        if (previous && previous.currency !== 'TRY')
          throw new SalesWriteError(
            400,
            'CURRENCY_MISMATCH',
            `Bu teklif ${previous.currency} cinsinden kayıtlı. Tutarı ilgili kayıt üzerinden güncelleyin.`,
          );
        const common = {
          expectedCaseVersion: work.version,
          amountMinor: attempt.amountMinor,
          currency: 'TRY',
          termsNote: previous?.termsNote ?? null,
          offeredPeriod: previous?.offeredPeriod ?? null,
        };
        const body = previous
          ? salesPriceReviseSchema.parse({ ...common, expectedPriceVersion: previous.priceVersion })
          : salesPriceCreateSchema.parse({ ...common, insurerId: attempt.insurerId });
        write = {
          caseId: work.id,
          command: {
            body: JSON.stringify(body),
            key: crypto.randomUUID(),
            priceId: previous?.priceId ?? null,
          },
        };
        setPending({ ...attempt, write });
      }
      const target = write;
      await verifyPriceCommand(target.caseId, target.command, (command) => {
        if (live.current) setPending({ ...attempt, write: { caseId: target.caseId, command } });
      });
      if (live.current) {
        setAmount('');
        setChoice('');
        setPending(null);
        setSaved('Teklif tutarı kaydedildi.');
        onSaved(target.caseId);
      }
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof SalesWriteError && cause.definitive) setPending(null);
      setError(cause instanceof Error ? cause.message : 'Teklif tutarı kaydedilemedi.');
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || !canOperate() || locked || !selected) return;
    const minor = priceMinor(amount);
    if (minor === null) {
      setError(moneyInputError(amount));
      return;
    }
    void save({ amountMinor: minor, insurerId: selected.id });
  }

  if (!enabled && !dirty && !locked && !saved) return null;
  const companyField = (
    <label className="renewal-offer-company">
      <span id={id + '-company-label'}>Sigorta şirketi</span>
      <select
        aria-labelledby={id + '-company-label'}
        value={selected?.id ?? ''}
        onChange={(event) => {
          setChoice(event.target.value);
          setError('');
          setSaved('');
        }}
        required
      >
        <option value="" disabled>
          Sigorta şirketi seçin
        </option>
        {active.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form className="renewal-offer-form renewal-record-card" onSubmit={submit} aria-labelledby={id}>
      <h3 id={id} className={companyRow ? 'sr-only' : undefined}>
        Teklif kaydı
      </h3>
      {enabled && customerId && <CustomerFormContext customerId={customerId} />}
      {saved && (
        <div className="sales-price-success today-next-step">
          <p role="status">{saved}</p>
          {onContinue && (
            <Button type="button" variant="outline" onClick={onContinue}>
              Yenileme sonucuna geç
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="customer-error">
          {error}
        </p>
      )}
      {busy && <p role="status">Teklif tutarı kaydediliyor…</p>}
      {pending && !busy && (
        <Button onClick={() => void save(pending)}>
          {pending.write?.command.result ? 'Kaydı doğrula' : 'Kaydı tekrar kontrol et'}
        </Button>
      )}
      {insurers.loading && <p role="status">Sigorta şirketleri yükleniyor…</p>}
      {insurers.error && (
        <p role="alert">
          Sigorta şirketleri yüklenemedi.{' '}
          <Button variant="outline" onClick={insurers.reload}>
            Yeniden yükle
          </Button>
        </p>
      )}
      {insurers.data && !active.length && <p>Katalogda aktif sigorta şirketi bulunamadı.</p>}
      {(!saved || enabled) && (
        <fieldset disabled={locked || !enabled || !canOperate()}>
          {setup}
          <div className="renewal-offer-entry">
            {!companyRow && preferred && selected ? (
              <div className="renewal-offer-default-company">
                <span>Sigorta şirketi</span>
                <p className="renewal-offer-insurer">{selected.name}</p>
              </div>
            ) : (
              active.length > 0 && companyField
            )}
            <label htmlFor={id + '-amount'}>
              Teklif tutarı (TL)
              <Input
                id={id + '-amount'}
                name="amount"
                inputMode="decimal"
                value={amount}
                placeholder="Örn. 12500"
                required
                maxLength={24}
                aria-describedby={id + '-echo'}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setSaved('');
                  setError('');
                }}
              />
            </label>
            <small id={id + '-echo'} className="money-echo" aria-live="polite">
              {moneyEcho(amount) ? 'Kaydedilecek: ' + moneyEcho(amount) : ''}
            </small>
          </div>
          {!companyRow && preferred && active.length > 1 && (
            <details>
              <summary>Sigorta şirketini değiştir</summary>
              {companyField}
            </details>
          )}
          <div className="renewal-offer-actions">
            {dirty && (
              <Button
                variant="outline"
                onClick={() => {
                  setAmount('');
                  setChoice('');
                  setError('');
                }}
              >
                Vazgeç
              </Button>
            )}
            <Button type="submit" disabled={!selected || !amount.trim()}>
              Tutarı kaydet
            </Button>
          </div>
        </fieldset>
      )}
    </form>
  );
}
