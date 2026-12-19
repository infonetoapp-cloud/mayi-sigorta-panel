import { useState, useRef, useId, useEffect, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { istanbulDay, shiftDeadlineDay } from './renewal-deadline';
import { storedPolicyDate } from '../policies/policy-display';
import { verifySalesCommand, SalesWriteError, type SalesAttempt } from '../sales/sales-write';
import type { TrackingItem } from '../../../shared/sales';

export function SharedDateEditor({
  entry,
  close,
  saved,
}: {
  entry: TrackingItem;
  close: () => void;
  saved: (date: string) => void;
}) {
  const [date, setDate] = useState(entry.cycleDate ?? '');
  const [manual, setManual] = useState(!!entry.manualDay);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SalesAttempt | null>(null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const editor = useId();
  const lock = useRef(false);
  useEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'center' });
  }, []);
  const locked = busy || !!pending;
  const changed =
    date !== (entry.cycleDate ?? '') || (!manual && entry.dateBasis !== 'KNOWN_END_DATE' && !!date);
  const first = date ? (manual ? date : shiftDeadlineDay(date, -15)) : '';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || !first || !changed || stale) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let attempt = pending ?? {
      key: crypto.randomUUID(),
      url: '/api/sales-cases/' + encodeURIComponent(entry.id) + '/followup',
      body: JSON.stringify({
        expectedCaseVersion: entry.caseVersion,
        sharedDate: date,
        dateBasis: manual ? 'MANUAL' : 'KNOWN_END_DATE',
      }),
    };
    try {
      await verifySalesCommand(attempt, (accepted) => {
        attempt = accepted;
        setPending(accepted);
      });
      setPending(null);
      saved(first);
    } catch (cause) {
      if (
        !attempt.result &&
        cause instanceof SalesWriteError &&
        (cause.definitive || [403, 404].includes(cause.status))
      ) {
        setPending(null);
        setStale([409, 404].includes(cause.status));
        setError(cause.message);
      } else {
        setPending(attempt);
        setError('Kayıt sonucu doğrulanamadı. Aynı işlemi güvenle kontrol edebilirsiniz.');
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <CustomerNumberGuard
        dirty={date !== (entry.cycleDate ?? '') && !stale && !pending}
        unresolved={locked}
        label="Vade tarihi"
      />
      <RecordEditorLayout
        id={editor}
        title={entry.cycleDate ? 'Tarihi düzelt' : 'Tarih ekle'}
        titleRef={heading}
        back="Listeye dön"
        onBack={close}
        locked={locked}
        context={<p>{entry.customerName}</p>}
      >
        <form className="customer-edit-form tracking-form" onSubmit={submit}>
          <strong>
            {[
              entry.branchName,
              entry.plate,
              entry.trackingLabel,
              entry.policyNumber,
              entry.insurerName,
            ]
              .filter(Boolean)
              .join(' · ')}
          </strong>
          <fieldset disabled={locked || stale}>
            <legend className="sr-only">Ortak vade</legend>
            <div className="customer-form-grid">
              <label>
                {manual ? 'Hatırlatma tarihi' : 'Poliçenin bitiş tarihi'}
                <input
                  required
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            </div>
            {!!entry.manualDay && (
              <label>
                <input
                  type="checkbox"
                  checked={!manual}
                  onChange={(e) => {
                    setManual(!e.target.checked);
                    setDate(e.target.checked ? '' : (entry.cycleDate ?? ''));
                  }}
                />
                Poliçenin bitiş tarihini biliyorum
              </label>
            )}
          </fieldset>
          {first && (
            <p>
              {first > istanbulDay()
                ? storedPolicyDate(first) + ' itibarıyla yenileme listesinde görünür.'
                : 'Bugün yenileme listesinde görünür.'}{' '}
              Kişisel hatırlatmalar değişmez.
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          {stale ? (
            <Button type="button" onClick={close}>
              Güncel listeye dön
            </Button>
          ) : (
            <Button type="submit" disabled={busy || !changed || !first}>
              {pending ? 'Kaydı kontrol et' : busy ? 'Kaydediliyor…' : 'Tarihi kaydet'}
            </Button>
          )}
        </form>
      </RecordEditorLayout>
    </>
  );
}
