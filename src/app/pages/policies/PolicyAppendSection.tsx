import { usePolicyAccess } from './use-policy-access';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  ApiResponse,
  PolicyDetailDto,
  PolicyAmendmentDto,
  PolicyExternalReferenceDto,
} from '../../../shared/types';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { readPolicyDetail } from './policy-read-schemas';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { policyDate, policyMoney, PolicyReadNotice } from './policy-display';
import { parseMoneyInput, MONEY_INPUT_HELP } from '../../lib/monetary';
type Kind = 'amendments' | 'external-references';
type Row = PolicyAmendmentDto | PolicyExternalReferenceDto;
const empty = {
  externalReference: '',
  effectiveDate: '',
  description: '',
  premiumDifference: '',
  currency: '',
  sourceNamespace: '',
  externalKey: '',
};
type Draft = typeof empty;
interface Attempt {
  url: string;
  method: 'POST';
  body: string;
  key: string;
}
interface Snapshot {
  policy: PolicyDetailDto;
  rows: Row[];
}
function signedMinor(value: string): bigint | null {
  return parseMoneyInput(value, true)?.minor ?? null;
}
function validDate(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}
/** Separate keyed mounts keep each append-only section's draft/attempt independent. */
export function PolicyAppendSection({
  kind,
  policy,
  onUpdated,
}: {
  kind: Kind;
  policy: PolicyDetailDto;
  onUpdated: (policy: PolicyDetailDto) => void;
}) {
  const url = `/api/policies/${encodeURIComponent(policy.id)}/${kind}`;
  const initial = useCustomerResource<Row[]>(url),
    isAmendment = kind === 'amendments';
  const title = isAmendment ? 'Zeyiller (poliçe değişiklikleri)' : 'Harici kayıt numaraları',
    addLabel = isAmendment ? 'Zeyil ekle' : 'Harici kayıt numarası ekle',
    saveLabel = isAmendment ? 'Zeyili kaydet' : 'Kayıt numarasını kaydet',
    successLabel = isAmendment ? 'Zeyil eklendi.' : 'Harici kayıt numarası eklendi.';
  const [draft, setDraft] = useState<Draft>(empty),
    [errors, setErrors] = useState<Partial<Draft>>({}),
    [open, setOpen] = useState(false),
    [draftVersion, setDraftVersion] = useState(policy.version);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null),
    [comparison, setComparison] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false),
    [blocked, setBlocked] = useState(false),
    [needsRead, setNeedsRead] = useState(false),
    [needsComparison, setNeedsComparison] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('');
  const editorId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const epoch = useRef(0),
    saving = useRef(false),
    readers = useRef(new Set<AbortController>()),
    completed = useRef(false),
    heading = useRef<HTMLHeadingElement>(null);
  useEffect(
    () => () => {
      epoch.current++;
      for (const c of readers.current) c.abort();
      readers.current.clear();
    },
    [],
  );
  useEffect(() => {
    if (open && !returnFocus.current) {
      heading.current?.focus();
      returnFocus.current = true;
    } else if (!open && !busy && returnFocus.current) {
      addButton.current?.focus();
      returnFocus.current = false;
    }
  }, [open, busy]);
  const rows = snapshot?.rows ?? initial.data,
    current = snapshot?.policy ?? policy,
    archived = policy.archivedAt != null || current.archivedAt != null;
  const { update } = usePolicyAccess(current);
  const hidden = blocked || !!initial.error,
    locked =
      busy ||
      blocked ||
      !!pending ||
      needsRead ||
      needsComparison ||
      archived ||
      !update ||
      !rows ||
      !!initial.error;
  async function scoped<T>(operation: (signal: AbortSignal) => Promise<T>) {
    const c = new AbortController();
    readers.current.add(c);
    try {
      return await operation(c.signal);
    } finally {
      readers.current.delete(c);
    }
  }
  function get<T>(target: string) {
    return scoped((signal) => readCustomerResource<T>(target, signal));
  }
  async function refresh() {
    if (busy) return;
    await load();
  }
  async function load() {
    const view = epoch.current;
    setBusy(true);
    try {
      const [fresh, list] = await Promise.all([
        scoped((signal) => readPolicyDetail(policy.id, signal)),
        get<Row[]>(url),
      ]);
      if (view !== epoch.current) return;
      if (!Array.isArray(list) || list.some((row) => row.policyId !== policy.id))
        throw new Error('INVALID_READBACK');
      setSnapshot({ policy: fresh, rows: list });
      onUpdated(fresh);
      if (completed.current) {
        completed.current = false;
        setSuccess(successLabel);
        setOpen(false);
        setDraft(empty);
        setErrors({});
        setComparison(null);
        setNeedsRead(false);
        setError('');
      } else if (fresh.archivedAt) {
        setNeedsComparison(true);
        setError('Bu poliçe yalnız görüntülenebilir.');
      } else {
        setComparison({ policy: fresh, rows: list });
        setNeedsComparison(false);
        setError('');
      }
    } catch (cause) {
      if (view !== epoch.current) return;
      const status =
        cause && typeof cause === 'object' && 'status' in cause ? Number(cause.status) : 0;
      if ([401, 403, 404].includes(status)) setBlocked(true);
      setError(
        completed.current
          ? 'İşlem kaydedildi. Poliçe ve liste yeniden yüklenebilir.'
          : 'Güncel poliçe ve liste okunamadı veya erişiminiz değişti. Taslağınız korundu; yeniden karşılaştırın.',
      );
    } finally {
      if (view === epoch.current) setBusy(false);
    }
  }
  async function send(attempt: Attempt) {
    if (saving.current || blocked || needsRead) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    const view = epoch.current;
    try {
      const csrf = await scoped((signal) => getCsrfToken(signal));
      if (view !== epoch.current) return;
      const response = await fetch(attempt.url, {
        method: attempt.method,
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': attempt.key,
        },
        body: attempt.body,
      });
      if (view !== epoch.current) return;
      if (response.status === 401) {
        parseAppError(401);
        setBlocked(true);
        setError('Oturum sona erdi. Yeniden giriş yapın.');
        return;
      }
      const envelope = (await response.json().catch(() => null)) as ApiResponse<Row> | null;
      if (view !== epoch.current) return;
      if (!response.ok) {
        if (response.status === 403) invalidateCsrfToken();
        const info = parseAppError(
          response.status,
          envelope && !envelope.success ? envelope.error : null,
        );
        if (info.isRetryable || response.status === 429) throw new Error('UNCERTAIN');
        setPending(null);
        if (response.status === 409) {
          setNeedsComparison(true);
          setComparison(null);
          setError(
            'Poliçe sürümü değişmiş veya aynı dış referans zaten kaydedilmiş olabilir. Taslağınız korundu; güncel listeyi karşılaştırıp yeniden onaylayın.',
          );
        } else {
          setError(info.message);
          if ([403, 404].includes(response.status)) setBlocked(true);
        }
        return;
      }
      if (!envelope?.success || envelope.data?.policyId !== policy.id || !envelope.data.id)
        throw new Error('UNCERTAIN');
      setPending(null);
      completed.current = true;
      setNeedsRead(true);
      await load();
    } catch {
      if (view === epoch.current) {
        setPending(attempt);
        setError(
          'İşlemin sonucu belirsiz. Form kilitlendi; aynı isteği aynı anahtarla yeniden deneyin. Sayfayı yenilemeyin.',
        );
      }
    } finally {
      saving.current = false;
      if (view === epoch.current) setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || saving.current) return;
    const v = Object.fromEntries(
        Object.entries(draft).map(([key, value]) => [key, value.trim()]),
      ) as Draft,
      invalid: Partial<Draft> = {};
    let payload: Record<string, unknown>;
    if (isAmendment) {
      if (!v.externalReference || v.externalReference.length > 200)
        invalid.externalReference = 'Zeyil numarası zorunludur (en fazla 200 karakter).';
      if (!validDate(v.effectiveDate)) invalid.effectiveDate = 'Geçerli YYYY-MM-DD tarihi girin.';
      if (!v.description || v.description.length > 2000)
        invalid.description = 'Açıklama zorunludur; en fazla 2000 karakter.';
      if (!!v.premiumDifference !== !!v.currency) {
        invalid.premiumDifference =
          'Prim farkı ve para birimini birlikte girin veya ikisini de boş bırakın.';
        invalid.currency = invalid.premiumDifference;
      }
      if (v.premiumDifference && signedMinor(v.premiumDifference) === null)
        invalid.premiumDifference = `Zeyil prim farkı eksi olabilir. ${MONEY_INPUT_HELP}`;
      if (
        v.currency &&
        (!/^[A-Z]{3}$/.test(v.currency) ||
          !new Set(Intl.supportedValuesOf('currency')).has(v.currency))
      )
        invalid.currency = 'Geçerli üç büyük harfli ISO para birimi girin.';
      payload = {
        externalReference: v.externalReference,
        effectiveDate: v.effectiveDate,
        description: v.description,
        premiumDifference: v.premiumDifference
          ? parseMoneyInput(v.premiumDifference, true)?.canonical
          : null,
        currency: v.currency || null,
      };
    } else {
      if (!v.sourceNamespace || v.sourceNamespace.length > 100)
        invalid.sourceNamespace = 'Kaynak adı zorunludur (en fazla 100 karakter).';
      if (!v.externalKey || v.externalKey.length > 200)
        invalid.externalKey = 'O sistemdeki kayıt numarası zorunludur (en fazla 200 karakter).';
      payload = { sourceNamespace: v.sourceNamespace, externalKey: v.externalKey };
    }
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    if (
      !isAmendment &&
      comparison?.rows.some(
        (row) =>
          'sourceNamespace' in row &&
          row.sourceNamespace === v.sourceNamespace &&
          row.externalKey === v.externalKey,
      )
    ) {
      setError('Bu kaynak ve kayıt numarası listede zaten var. Numarayı düzeltin veya vazgeçin.');
      return;
    }
    void send({
      url,
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        expectedVersion: comparison?.policy.version ?? draftVersion,
      }),
      key: crypto.randomUUID(),
    });
  }
  function field(key: keyof Draft, label: string, type = 'text', maximum?: number) {
    return (
      <div>
        <label htmlFor={`append-${kind}-${key}`}>{label}</label>
        {key === 'description' ? (
          <textarea
            id={`append-${kind}-${key}`}
            value={draft[key]}
            maxLength={maximum}
            aria-invalid={!!errors[key]}
            aria-describedby={errors[key] ? `append-error-${kind}-${key}` : undefined}
            onChange={(e) => setDraft((previous) => ({ ...previous, [key]: e.target.value }))}
          />
        ) : (
          <Input
            id={`append-${kind}-${key}`}
            type={type}
            value={draft[key]}
            maxLength={maximum}
            aria-invalid={!!errors[key]}
            aria-describedby={errors[key] ? `append-error-${kind}-${key}` : undefined}
            onChange={(e) => setDraft((previous) => ({ ...previous, [key]: e.target.value }))}
          />
        )}{' '}
        {errors[key] && (
          <p className="customer-field-error" id={`append-error-${kind}-${key}`}>
            {errors[key]}
          </p>
        )}
      </div>
    );
  }
  const preview = draft.premiumDifference.trim()
    ? signedMinor(draft.premiumDifference.trim())
    : null;
  function closeEditor() {
    setOpen(false);
    setDraft(empty);
    setComparison(null);
    setNeedsComparison(false);
    setError('');
  }
  return (
    <Card className={open && !hidden ? 'policy-editor-workspace' : undefined}>
      {!open && (
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <p className="customer-legacy-hint">
            {isAmendment
              ? 'Poliçe kesildikten sonra yapılan değişiklikleri burada saklayın.'
              : 'Poliçeyi başka bir sistemde de bulabilmek için sistemin adını ve oradaki kayıt numarasını yazın.'}
          </p>
        </CardHeader>
      )}
      <CardContent>
        <PolicyReadNotice
          loading={!snapshot && initial.loading}
          error={initial.error}
          reload={initial.reload}
        />
        {archived && <p>Bu poliçenin geçmişi yalnız görüntülenebilir.</p>}
        {error && <p role="alert">{error}</p>}
        {success && <p role="status">{success}</p>}
        {busy && <p role="status">İşlem sürüyor…</p>}
        {pending && (
          <Button disabled={busy || blocked} variant="outline" onClick={() => void send(pending)}>
            Aynı işlemi yeniden dene
          </Button>
        )}
        {needsRead && (
          <Button disabled={busy} variant="outline" onClick={() => void refresh()}>
            Kayıtlı listeyi kontrol et
          </Button>
        )}
        {needsComparison && !blocked && (
          <Button disabled={busy} variant="outline" onClick={() => void refresh()}>
            Güncel kayıtları karşılaştır
          </Button>
        )}
        {!hidden && (
          <>
            {update && !archived && !open && (
              <Button
                ref={addButton}
                disabled={locked}
                onClick={() => {
                  setOpen(true);
                  setDraft(empty);
                  setErrors({});
                  setDraftVersion(current.version);
                  setComparison(null);
                  setError('');
                  setSuccess('');
                }}
              >
                {addLabel}
              </Button>
            )}
            {open && (
              <RecordEditorLayout
                id={editorId}
                title={addLabel}
                titleRef={heading}
                back={isAmendment ? 'Zeyillere dön' : 'Harici kayıt numaralarına dön'}
                onBack={closeEditor}
                locked={busy || !!pending || needsRead}
                context={
                  <p>
                    {current.policyNumber} · {current.insurer.name}
                  </p>
                }
              >
                <form
                  className="policy-contract-form policy-append-form"
                  aria-label={isAmendment ? 'Yeni zeyil formu' : 'Yeni harici kayıt numarası formu'}
                  noValidate
                  onSubmit={submit}
                >
                  <fieldset disabled={locked}>
                    <div className="customer-form-grid">
                      {isAmendment ? (
                        <>
                          {field('externalReference', 'Zeyil numarası', 'text', 200)}
                          {field('effectiveDate', 'Geçerlilik tarihi', 'date')}
                          {field('premiumDifference', 'Prim farkı')}
                          {field('currency', 'Para birimi (ör. TRY)', 'text', 3)}
                          <div className="policy-append-description">
                            {field('description', 'Açıklama', 'text', 2000)}
                          </div>
                        </>
                      ) : (
                        <>
                          {field('sourceNamespace', 'Kaynak adı', 'text', 100)}
                          {field('externalKey', 'O sistemdeki kayıt numarası', 'text', 200)}
                        </>
                      )}
                    </div>
                  </fieldset>
                  {isAmendment ? (
                    <p className="customer-legacy-hint">
                      Prim değiştiyse farkı ve para birimini girin. Ör. 250,50 veya -250,50.{' '}
                      {preview !== null && draft.currency
                        ? `Önizleme: ${policyMoney(Number(preview), draft.currency)}`
                        : ''}
                    </p>
                  ) : null}
                  {comparison && (
                    <aside className="company-contact-comparison" role="status">
                      <strong>Karşılaştırılan poliçe sürümü: {comparison.policy.version}</strong>
                      <p>
                        Güncel listedeki kayıtları taslağınızla karşılaştırın. Aynı referans varsa
                        yeniden eklemeyin; yeni işlem için açıkça onaylayın.
                      </p>
                      <p>
                        {isAmendment
                          ? `${draft.externalReference} · ${draft.effectiveDate} · ${draft.description}`
                          : `${draft.sourceNamespace} · ${draft.externalKey}`}
                      </p>
                    </aside>
                  )}
                  <div className="customer-form-actions record-editor-actions">
                    <Button type="submit" disabled={locked}>
                      {comparison ? 'Karşılaştırdım, kaydet' : saveLabel}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy || !!pending || needsRead}
                      onClick={closeEditor}
                    >
                      Vazgeç
                    </Button>
                  </div>
                </form>
              </RecordEditorLayout>
            )}
            {(!open || comparison) && rows && !rows.length && <p>Bu bölümde kayıt bulunmuyor.</p>}
            <ul className="customer-related-list" hidden={open && !comparison}>
              {rows?.map((row) => (
                <li key={row.id}>
                  {'effectiveDate' in row ? (
                    <>
                      <strong>{row.externalReference}</strong>
                      <span>{policyDate(row.effectiveDate)}</span>
                      <p className="policy-history-text">{row.description}</p>
                      <span>
                        {row.premiumDifferenceMinor == null
                          ? 'Prim farkı belirtilmedi'
                          : row.currency
                            ? policyMoney(row.premiumDifferenceMinor, row.currency)
                            : 'Prim farkının para birimi belirtilmedi'}
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>{row.sourceNamespace}</strong>
                      <span>{row.externalKey}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
