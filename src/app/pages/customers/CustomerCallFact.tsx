import { useId, useState, type FormEvent } from 'react';
import { useCan } from '../../access';
import { Copy, Phone, Plus } from 'lucide-react';
import { formatPhone, phoneProblem } from '../../../shared/phone';
import type { PrimaryContactSummary } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';

const telHrefOf = (number: string) => 'tel:' + number.replace(/[\s().-]+/g, '');

/** Copies the number; shows a short "Kopyalandı" note. Hidden where the clipboard is unavailable. */
function CopyNumber({ number }: { number: string }) {
  const [copied, setCopied] = useState(false);
  if (typeof navigator === 'undefined' || !navigator.clipboard) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="customer-call-copy"
      aria-label={copied ? 'Numara kopyalandı' : 'Numarayı kopyala'}
      title={copied ? 'Kopyalandı' : 'Numarayı kopyala'}
      onClick={() =>
        void navigator.clipboard.writeText(number).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          },
          () => setCopied(false),
        )
      }
    >
      <Copy aria-hidden="true" />
    </Button>
  );
}

/**
 * Adds a phone to the customer without leaving the call screen. Reads the current customer first:
 * if a colleague added a number meanwhile, that number is shown instead of overwriting it.
 */
export function AddPhone({
  customerId,
  onAdded,
}: {
  customerId: string;
  onAdded: (phone: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key] = useState(() => crypto.randomUUID());
  async function save(event: FormEvent) {
    event.preventDefault();
    const phone = value.trim();
    if (!phone || phone.length > 50 || phoneProblem(phone))
      return setError('Telefon numarasını alan koduyla yazın, örneğin 0532 000 00 00.');
    setBusy(true);
    setError('');
    try {
      const url = `/api/customers/${encodeURIComponent(customerId)}`;
      const current = await fetch(url, { cache: 'no-store' });
      const read = (await current.json().catch(() => null)) as {
        success?: boolean;
        data?: { version?: number; phone?: string | null };
      } | null;
      if (!current.ok || !read?.success || typeof read.data?.version !== 'number')
        throw new Error('Müşteri bilgisi okunamadı. Yeniden deneyin.');
      if (read.data.phone?.trim()) {
        onAdded(read.data.phone.trim());
        return;
      }
      const csrf = await getCsrfToken();
      const response = await fetch(url, {
        method: 'PATCH',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ expectedVersion: read.data.version, phone }),
      });
      if (response.status === 403) {
        invalidateCsrfToken();
        throw new Error('Telefon eklemek için müşteri düzenleme izniniz yok.');
      }
      if (response.status === 409)
        throw new Error('Müşteri kaydı az önce değişti. Yeniden kaydedin.');
      if (!response.ok) throw new Error('Telefon kaydedilemedi. Yeniden deneyin.');
      onAdded(phone);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Telefon kaydedilemedi. Yeniden deneyin.');
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <span className="customer-call-missing">
        Telefon yok
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Plus aria-hidden="true" /> Telefon ekle
        </Button>
      </span>
    );
  return (
    <form className="customer-call-add" onSubmit={(event) => void save(event)}>
      <label htmlFor={id}>Telefon numarası</label>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="off"
        maxLength={50}
        value={value}
        disabled={busy}
        autoFocus
        onChange={(event) => {
          setValue(event.target.value);
          setError('');
        }}
      />
      {error && <p role="alert">{error}</p>}
      <div className="customer-call-add-actions">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? 'Kaydediliyor…' : 'Kaydet'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setValue('');
            setError('');
          }}
        >
          Vazgeç
        </Button>
      </div>
    </form>
  );
}

export function CustomerCallFact({
  phone,
  primaryContact,
  customerId,
  onPhoneAdded,
}: {
  phone: string | null;
  primaryContact?: PrimaryContactSummary;
  /** When given, a missing customer phone can be added in place. */
  customerId?: string;
  onPhoneAdded?: (phone: string) => void;
}) {
  const [added, setAdded] = useState<string | null>(null);
  const canUpdate = useCan('customer.update');
  const directPhone = primaryContact?.phone?.trim();
  const number = directPhone || phone?.trim() || added || undefined;
  const href = number && telHrefOf(number);
  const addPhone =
    customerId && canUpdate ? (
      <AddPhone
        customerId={customerId}
        onAdded={(value) => {
          setAdded(value);
          onPhoneAdded?.(value);
        }}
      />
    ) : (
      'Telefon belirtilmedi'
    );
  if (!primaryContact)
    return (
      <div className="customer-call-fact">
        <dt>
          <Phone size={16} aria-hidden="true" /> Telefon
        </dt>
        <dd>
          {href && number ? (
            <span className="customer-call-line">
              <Button asChild variant="outline" className="customer-call-number">
                <a href={href}>
                  <Phone aria-hidden="true" />
                  {formatPhone(number)}
                </a>
              </Button>
              <CopyNumber number={number} />
            </span>
          ) : (
            addPhone
          )}
        </dd>
      </div>
    );

  return (
    <div className="customer-call-fact" data-primary>
      <dt>Ana irtibat</dt>
      <dd className="customer-call-contact">
        <strong>{primaryContact.displayName}</strong>
        {primaryContact.role && <span className="customer-call-role">{primaryContact.role}</span>}
        {href && number ? (
          <span className="customer-call-line">
            <Button asChild variant="outline" className="customer-call-number">
              <a
                href={href}
                aria-label={
                  directPhone
                    ? primaryContact.displayName + ' numarasını ara: ' + formatPhone(number)
                    : undefined
                }
              >
                <Phone aria-hidden="true" />
                {directPhone ? formatPhone(number) : 'Şirketi ara · ' + formatPhone(number)}
              </a>
            </Button>
            <CopyNumber number={number} />
          </span>
        ) : (
          <span className="customer-call-role">Telefon belirtilmedi</span>
        )}
      </dd>
    </div>
  );
}
