import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PolicyDetailDto } from '../../../shared/types';
import {
  financeCommandSchema,
  financeMethodLabels,
  financeReasons,
  type FinanceCommand,
  type FinanceDetail,
  type FinanceEntry,
} from '../../../shared/finance';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import {
  compareEdits,
  FieldConflictChoices,
  type ConflictChoices,
} from '../../components/ui/field-conflicts';
import { readCustomerResource } from '../customers/customer-resource';
import { financeDetailFor } from './finance-read-schemas';
import { readPolicyDetail } from '../policies/policy-read-schemas';
import { premiumInput } from '../policies/policy-form-model';
import { MONEY_INPUT_HELP, parseMoneyInput } from '../../lib/monetary';
import { policyMoney, storedPolicyDate } from '../policies/policy-display';
import { useFinanceWrite } from './use-finance-write';
import type { TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { istanbulDay } from '../renewals/renewal-deadline';
type Kind = FinanceCommand['kind'];
const financeLabels = { amount: 'Tutar', dueDate: 'Vade' };

export function FinanceEditor({
  kind,
  policy,
  canCorrect,
  detail,
  entry,
  onRisk,
  onClose,
  onDone,
}: {
  kind: Kind;
  policy?: PolicyDetailDto;
  canCorrect?: boolean;
  detail?: FinanceDetail;
  entry?: FinanceEntry;
  onRisk: (risk: TaskOperationRisk) => void;
  onClose: () => void;
  onDone: (d: FinanceDetail) => void;
}) {
  const headingId = useId();
  const correction = canCorrect ?? detail?.canCorrect ?? false;
  const dueOnly = kind === 'ADJUST' && !correction;
  const [reference, setReference] = useState(''),
    [nextDue, setNextDue] = useState(''),
    [currentDue, setCurrentDue] = useState(detail?.receivable.dueDate ?? '');
  const original = detail?.receivable,
    [remaining, setRemaining] = useState(original?.remainingMinor ?? 0),
    [version, setVersion] = useState(original?.version ?? policy?.version ?? 1),
    [amount, setAmount] = useState(
      kind === 'ADJUST' && original
        ? premiumInput(original.amountMinor)
        : kind === 'CREATE' && policy
          ? premiumInput(policy.grossPremiumMinor).replace('.', ',')
          : '',
    ),
    [date, setDate] = useState(
      kind === 'ADJUST'
        ? (original?.dueDate ?? '')
        : kind === 'COLLECT'
          ? (detail?.today ?? istanbulDay())
          : '',
    ),
    [first, setFirst] = useState(''),
    [firstDate, setFirstDate] = useState(istanbulDay),
    [adjustBase, setAdjustBase] = useState(() => ({
      amount: original ? premiumInput(original.amountMinor) : '',
      dueDate: original?.dueDate ?? '',
    })),
    [choices, setChoices] = useState<ConflictChoices>({}),
    [method, setMethod] = useState<keyof typeof financeMethodLabels | ''>(''),
    [reason, setReason] = useState(dueOnly ? 'DUE_DATE_CHANGED' : ''),
    [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState(''),
    [comparing, setComparing] = useState(false),
    [fresh, setFresh] = useState<{
      version: number;
      amountMinor: number;
      remainingMinor: number;
      dueDate?: string;
    } | null>(null);
  const writer = useFinanceWrite(onDone),
    titleRef = useRef<HTMLHeadingElement>(null),
    errorRef = useRef<HTMLParagraphElement>(null),
    controller = useRef<AbortController | null>(null);
  useEffect(() => {
    titleRef.current?.focus();
    return () => controller.current?.abort();
  }, []);
  useEffect(() => {
    onRisk({ dirty: true, unresolved: writer.unresolved || comparing });
  }, [writer.unresolved, comparing, onRisk]);
  useEffect(() => {
    if (writer.duplicate) document.getElementById(headingId + '-duplicate')?.focus();
    else if (error || writer.error) errorRef.current?.focus();
  }, [error, writer.error, writer.duplicate, headingId]);
  const currency = original?.currency ?? policy?.currency ?? 'TRY',
    titles = {
      CREATE: 'Borç ve ilk ödeme',
      COLLECT: 'Tahsilat kaydet',
      REVERSE: 'Hatalı tahsilatı ters kaydet',
      ADJUST: dueOnly
        ? 'Vade belirle'
        : original?.review
          ? 'Borcu kesinleştir'
          : 'Alacak / vade düzelt',
      VOID: 'Alacak kaydını iptal et',
    };
  const compare = useCallback(async () => {
    if (writer.unresolved || comparing) return;
    setComparing(true);
    setFresh(null);
    setChoices({});
    setConfirmed(false);
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    try {
      if (original) {
        const d = await readCustomerResource(
          '/api/finance/receivables/' + encodeURIComponent(original.id),
          c.signal,
          financeDetailFor(original.id),
        );
        if (!d.canManage || d.receivable.version < version) throw Error('COMPARISON_FAILED');
        if (!c.signal.aborted) setFresh(d.receivable);
      } else if (policy) {
        const p = await readPolicyDetail(policy.id, c.signal);
        if (
          p.currency !== currency ||
          p.archivedAt ||
          p.status !== 'ACTIVE' ||
          p.version < policy.version
        )
          throw Error('COMPARISON_FAILED');
        if (!c.signal.aborted)
          setFresh({ version: p.version, amountMinor: p.grossPremiumMinor, remainingMinor: 0 });
      }
    } catch {
      if (!c.signal.aborted) setError('Güncel kayıt veya yetki doğrulanamadı. Taslağınız korundu.');
    } finally {
      if (!c.signal.aborted) setComparing(false);
    }
  }, [writer.unresolved, comparing, original, policy, currency, version]);
  const currentAdjustment =
    kind === 'ADJUST' && fresh?.dueDate !== undefined
      ? { amount: premiumInput(fresh.amountMinor), dueDate: fresh.dueDate }
      : null;
  const parsedAmount = parseMoneyInput(amount);
  const comparison =
    currentAdjustment &&
    compareEdits(
      adjustBase,
      { amount: parsedAmount?.canonical ?? amount, dueDate: date },
      currentAdjustment,
      choices,
    );
  const paymentAmount = parsedAmount?.minor ?? null;
  const initial = parseMoneyInput(first.trim() || '0');
  const after =
    kind === 'CREATE' && initial && parsedAmount
      ? parsedAmount.minor - initial.minor
      : kind === 'COLLECT' && parsedAmount
        ? BigInt(remaining) - parsedAmount.minor
        : null;
  return (
    <RecordEditorLayout
      id={headingId}
      title={titles[kind]}
      titleRef={titleRef}
      back={original ? 'Alacak detayına dön' : 'Tahsilat listesine dön'}
      onBack={onClose}
      locked={writer.unresolved || comparing}
      context={
        <>
          <p>
            {original?.customerName ?? policy?.customer.displayName} ·{' '}
            {original?.policyNumber ?? policy?.policyNumber} ·{' '}
            {original?.branchName ?? policy?.branch?.name}
            {(original?.plate || policy?.vehicle?.details.plate) &&
              ' · ' + (original?.plate || policy?.vehicle?.details.plate)}
            {policy &&
              ' · ' + storedPolicyDate(policy.startDate) + ' – ' + storedPolicyDate(policy.endDate)}
            {original?.startDate &&
              original.endDate &&
              ' · ' +
                storedPolicyDate(original.startDate) +
                ' – ' +
                storedPolicyDate(original.endDate)}
          </p>
          {original && (
            <p>
              Mevcut borç <strong>{policyMoney(remaining, currency)}</strong>
            </p>
          )}
        </>
      }
    >
      {kind === 'CREATE' && (
        <p>Toplam borcu kontrol edin. Henüz ödeme almadıysanız ilk tahsilatı boş bırakın.</p>
      )}
      {kind === 'ADJUST' && original?.review === 'PREMIUM' && (
        <p>
          Güncel prim {policyMoney(original.premiumMinor!, currency)}. Müşteriyle anlaşılan toplam
          borcu kontrol edip kaydedin.
        </p>
      )}
      {kind === 'REVERSE' && entry && (
        <p>
          {policyMoney(entry.amountMinor, currency)} tutarındaki kayıt korunacak; tamamı için ters
          kayıt eklenecek. Bu işlem gerçek para iadesi yapmaz.
        </p>
      )}
      <form
        className={kind === 'COLLECT' ? 'payment-entry' : undefined}
        aria-labelledby={headingId}
        onChange={() => {
          writer.clearDuplicate();
          setError('');
        }}
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (writer.locked || comparing || writer.duplicate) return;
          setError('');
          if ((kind === 'COLLECT' || (kind === 'CREATE' && initial?.minor)) && !method) {
            setError('Ödemeyi nasıl aldığınızı seçin.');
            return;
          }
          if (!confirmed) {
            setError('Bilgileri kontrol edip onay kutusunu işaretleyin.');
            return;
          }
          if (kind === 'CREATE' && !initial) {
            setError(MONEY_INPUT_HELP);
            return;
          }
          if (after !== null && after < 0n) {
            setError('Tahsilat kalan borcu aşamaz.');
            return;
          }
          if (
            (kind === 'CREATE' && initial?.minor && firstDate > istanbulDay()) ||
            (kind === 'COLLECT' && detail && date > detail.today)
          ) {
            setError('Gelecekteki bir tarihe tahsilat giremezsiniz.');
            return;
          }
          let input: unknown;
          let referenceHash: string | undefined;
          if (
            method === 'BANK' &&
            reference.trim() &&
            (kind === 'COLLECT' || (kind === 'CREATE' && initial?.minor))
          ) {
            setComparing(true);
            try {
              const digest = await crypto.subtle.digest(
                'SHA-256',
                new TextEncoder().encode(reference.replace(/\s+/g, '').toUpperCase()),
              );
              referenceHash = Array.from(new Uint8Array(digest), (b) =>
                b.toString(16).padStart(2, '0'),
              ).join('');
            } catch {
              setError('Referans doğrulanamadı. Yeniden deneyin.');
              return;
            } finally {
              setComparing(false);
            }
          }
          const enteredAmount = parsedAmount?.canonical;
          if (
            ['CREATE', 'COLLECT', 'ADJUST'].includes(kind) &&
            (paymentAmount ?? 0n) <= 0n &&
            !(
              kind === 'ADJUST' &&
              original?.review &&
              original.collectedMinor > 0 &&
              paymentAmount === 0n
            )
          ) {
            setError(`Sıfırdan büyük bir tutar girin. ${MONEY_INPUT_HELP}`);
            return;
          }
          if (kind === 'CREATE' && policy)
            input = {
              kind,
              policyId: policy.id,
              customerId: policy.customerId,
              expectedPolicyVersion: version,
              amount: enteredAmount,
              dueDate: date,
              method: 'DEFERRED',
              ...(initial?.minor
                ? {
                    initial: {
                      amount: initial.canonical,
                      receivedDate: firstDate,
                      method,
                      referenceHash,
                    },
                  }
                : {}),
            };
          else if (original) {
            const base = { kind, receivableId: original.id, expectedVersion: version };
            input =
              kind === 'COLLECT'
                ? {
                    ...base,
                    policyId: original.policyId,
                    customerId: original.customerId,
                    amount: enteredAmount,
                    receivedDate: date,
                    referenceHash,
                    ...(nextDue && after && after > 0n && nextDue !== currentDue
                      ? { nextDueDate: nextDue }
                      : {}),
                    method,
                  }
                : kind === 'REVERSE'
                  ? { ...base, entryId: entry?.id, reasonCode: reason }
                  : kind === 'ADJUST'
                    ? {
                        ...base,
                        expectedPolicyVersion: original.policyVersion,
                        ...(original.review ? { settle: true } : {}),
                        amount: enteredAmount,
                        dueDate: date,
                        reasonCode: reason,
                      }
                    : { ...base, reasonCode: reason };
          }
          const parsed = financeCommandSchema.safeParse(input);
          if (!parsed.success) {
            setError('Geçerli tutar, tarih ve gerekli seçimleri girin. Tutar örneği: 1250.50.');
            return;
          }
          writer.submit(parsed.data);
        }}
      >
        <fieldset disabled={writer.locked || comparing}>
          <legend className="sr-only">{titles[kind]}</legend>
          <div className="finance-fields">
            {['CREATE', 'COLLECT', 'ADJUST'].includes(kind) && (
              <>
                <div className="finance-field">
                  <div className="finance-field-title">
                    <label htmlFor={headingId + '-amount'}>
                      {kind === 'COLLECT' ? 'Tutar' : 'Toplam borç'} ({currency}) *
                    </label>
                    {kind === 'COLLECT' && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={remaining <= 0}
                        onClick={() => {
                          setAmount(premiumInput(remaining).replace('.', ','));
                          setConfirmed(false);
                          setError('');
                          writer.clearDuplicate();
                        }}
                      >
                        Tamamını aldım
                      </Button>
                    )}
                  </div>
                  <input
                    id={headingId + '-amount'}
                    name="amount"
                    readOnly={dueOnly || (kind === 'CREATE' && !correction)}
                    required
                    maxLength={24}
                    inputMode="decimal"
                    value={amount}
                    placeholder="1.250,50"
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setConfirmed(false);
                      setError('');
                    }}
                  />
                </div>
                <div className="finance-field">
                  <div className="finance-field-title">
                    <label htmlFor={headingId + '-date'}>
                      {kind === 'COLLECT' ? 'Tahsilat tarihi *' : 'Ödeme vadesi (isteğe bağlı)'}
                    </label>
                    {kind === 'COLLECT' && detail && date !== detail.today && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setDate(detail.today);
                          setConfirmed(false);
                          setError('');
                          writer.clearDuplicate();
                        }}
                      >
                        Bugün
                      </Button>
                    )}
                  </div>
                  <input
                    id={headingId + '-date'}
                    name="date"
                    type="date"
                    required={kind === 'COLLECT'}
                    value={date}
                    max={kind === 'COLLECT' ? detail?.today : undefined}
                    onInput={(e) => {
                      setDate(e.currentTarget.value);
                      setConfirmed(false);
                    }}
                    onChange={(e) => {
                      setDate(e.target.value);
                      setConfirmed(false);
                    }}
                  />
                </div>
              </>
            )}
            {kind === 'CREATE' && (
              <>
                <div className="finance-field">
                  <div className="finance-field-title">
                    <label htmlFor={headingId + '-first'}>İlk tahsilat ({currency})</label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFirst(amount);
                        setConfirmed(false);
                        setError('');
                        writer.clearDuplicate();
                      }}
                    >
                      Tamamını aldım
                    </Button>
                  </div>
                  <input
                    id={headingId + '-first'}
                    name="first"
                    inputMode="decimal"
                    maxLength={24}
                    value={first}
                    placeholder="0,00"
                    onChange={(e) => {
                      setFirst(e.target.value);
                      setConfirmed(false);
                      setError('');
                    }}
                  />
                </div>
                {!!initial?.minor && (
                  <label>
                    Tahsilat tarihi *
                    <input
                      type="date"
                      required
                      value={firstDate}
                      max={istanbulDay()}
                      onChange={(e) => {
                        setFirstDate(e.target.value);
                        setConfirmed(false);
                      }}
                    />
                  </label>
                )}
              </>
            )}
            {(kind === 'COLLECT' || (kind === 'CREATE' && !!initial?.minor)) && (
              <label>
                Tahsilat yöntemi *
                <select
                  name="method"
                  required
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value as keyof typeof financeMethodLabels);
                    setConfirmed(false);
                  }}
                >
                  <option value="">Yöntem seçin</option>
                  {Object.entries(financeMethodLabels)
                    .filter(([code]) => code !== 'DEFERRED')
                    .map(([code, label]) => (
                      <option value={code} key={code}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {method === 'BANK' &&
              (kind === 'COLLECT' || (kind === 'CREATE' && !!initial?.minor)) && (
                <label>
                  Banka işlem referansı (isteğe bağlı)
                  <input
                    value={reference}
                    maxLength={80}
                    autoComplete="off"
                    onChange={(e) => {
                      setReference(e.target.value);
                      setConfirmed(false);
                    }}
                  />
                </label>
              )}
            {kind === 'COLLECT' && after !== null && after > 0n && !!paymentAmount && (
              <details className="payment-due">
                <summary>
                  {nextDue
                    ? 'Yeni vade · ' + storedPolicyDate(nextDue)
                    : currentDue
                      ? 'Vade · ' + storedPolicyDate(currentDue) + ' · Değiştir'
                      : 'Vade ekle (isteğe bağlı)'}
                </summary>
                <label>
                  Yeni vade (isteğe bağlı)
                  <input
                    type="date"
                    value={nextDue}
                    onChange={(e) => {
                      setNextDue(e.target.value);
                      setConfirmed(false);
                    }}
                  />
                  <small>
                    {currentDue
                      ? 'Boş bırakırsanız ' + storedPolicyDate(currentDue) + ' korunur.'
                      : 'Ödeme günü belli değilse boş bırakın.'}
                  </small>
                </label>
              </details>
            )}
            {!dueOnly && ['REVERSE', 'ADJUST', 'VOID'].includes(kind) && (
              <label>
                Düzeltme nedeni *
                <select
                  name="reason"
                  required
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setConfirmed(false);
                  }}
                >
                  <option value="">Neden seçin</option>
                  {Object.entries(financeReasons).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {kind === 'COLLECT' && paymentAmount !== null && paymentAmount > 0n && date && (
            <p>
              {policyMoney(Number(paymentAmount), currency)} · {storedPolicyDate(date)} ·{' '}
              {method && financeMethodLabels[method]}
            </p>
          )}
          {kind === 'CREATE' &&
            policy &&
            paymentAmount != null &&
            paymentAmount !== BigInt(policy.grossPremiumMinor) && (
              <p role="alert">
                Poliçe primi {policyMoney(policy.grossPremiumMinor, currency)}. Farklı bir borç
                kaydediyorsunuz.
              </p>
            )}
          {kind === 'ADJUST' && original?.review && paymentAmount !== null && (
            <p role="status">
              Alınan {policyMoney(original.collectedMinor, currency)} ·{' '}
              {BigInt(original.collectedMinor) > paymentAmount
                ? 'Müşteri lehine fark ' +
                  policyMoney(original.collectedMinor - Number(paymentAmount), currency) +
                  ' · İade yapılmaz.'
                : 'Kesinleşecek kalan ' +
                  policyMoney(Number(paymentAmount) - original.collectedMinor, currency)}
            </p>
          )}
          {after !== null && (
            <p role="status" className="finance-balance">
              {after < 0n ? (
                'Tahsilat kalan borcu aşamaz'
              ) : (
                <>
                  Ödeme sonrası kalan <strong>{policyMoney(Number(after), currency)}</strong>
                </>
              )}
            </p>
          )}
          <label className="finance-confirm">
            <input
              name="confirmed"
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {kind === 'COLLECT'
              ? 'Bu tutarı acentenin aldığını onaylıyorum'
              : kind === 'CREATE'
                ? initial?.minor
                  ? 'Borcu ve ilk tahsilatı onaylıyorum'
                  : 'Borç tutarını onaylıyorum'
                : dueOnly
                  ? 'Yeni vadeyi onaylıyorum'
                  : 'Düzeltmeyi ve nedenini onaylıyorum'}
          </label>
        </fieldset>
        <div className="customer-form-actions record-editor-actions">
          <Button
            type="button"
            variant="outline"
            disabled={writer.unresolved || comparing}
            onClick={onClose}
          >
            Vazgeç
          </Button>
          <Button
            type="submit"
            disabled={writer.locked || comparing || !!writer.duplicate}
            variant={kind === 'VOID' ? 'danger' : 'default'}
          >
            {kind === 'CREATE'
              ? initial?.minor
                ? 'Borcu ve tahsilatı kaydet'
                : 'Borcu kaydet'
              : kind === 'COLLECT'
                ? 'Tahsilatı kaydet'
                : kind === 'REVERSE'
                  ? 'Ters kaydı oluştur'
                  : kind === 'VOID'
                    ? 'Alacağı iptal et'
                    : 'Düzeltmeyi kaydet'}
          </Button>
        </div>
      </form>
      {writer.duplicate && (
        <div className="finance-warning" role="alert" tabIndex={-1} id={headingId + '-duplicate'}>
          <strong>Bu ödemeyi daha önce kaydetmiş olabilirsiniz.</strong>
          <p>
            Aynı gün, tutar ve yöntemle kayıt var. {writer.duplicate.actorName} ·{' '}
            {new Date(writer.duplicate.createdAt).toLocaleString('tr-TR', {
              timeZone: 'Europe/Istanbul',
            })}
          </p>
          <div className="customer-form-actions">
            <Button type="button" onClick={onClose}>
              Mevcut kaydı gör
            </Button>
            <Button type="button" variant="outline" onClick={writer.confirmDistinct}>
              Ayrı bir ödeme aldım, kaydet
            </Button>
          </div>
        </div>
      )}
      {writer.busy && <p role="status">Kayıt ve güncel bakiye kontrol ediliyor…</p>}
      {(error || writer.error) && (
        <p ref={errorRef} tabIndex={-1} role="alert">
          {error || writer.error}
        </p>
      )}
      <div className="customer-form-actions">
        {writer.pending && (
          <Button disabled={writer.busy} onClick={writer.retry}>
            Aynı kaydı güvenle yeniden dene
          </Button>
        )}
        {writer.accepted && (
          <Button disabled={writer.busy} onClick={writer.retryRead}>
            Yalnız kaydı ve bakiyeyi kontrol et
          </Button>
        )}
        {writer.needsRefresh && (
          <Button disabled={comparing} variant="outline" onClick={() => void compare()}>
            Güncel bilgileri karşılaştır
          </Button>
        )}
        {fresh && (
          <div>
            <p role="status">
              Güncel tutar {policyMoney(fresh.amountMinor, currency)} · Kalan{' '}
              {policyMoney(fresh.remainingMinor, currency)}
              {fresh.dueDate && ` · Vade ${storedPolicyDate(fresh.dueDate)}`}.
            </p>
            {kind === 'COLLECT' && nextDue && currentDue !== fresh.dueDate && (
              <p>
                Vade başka bir işlemde değişti. Güncel tarih korunacak. Gerekirse yeni vadeyi tekrar
                seçin.
              </p>
            )}
            {comparison && (
              <FieldConflictChoices
                conflicts={comparison.conflicts}
                choices={choices}
                labels={financeLabels}
                format={(name, value) => {
                  if (name === 'dueDate')
                    return value ? storedPolicyDate(value) : 'Vade belirlenmedi';
                  const parsed = parseMoneyInput(value);
                  return parsed ? policyMoney(Number(parsed.minor), currency) : value;
                }}
                onChange={(name, choice) => setChoices((prev) => ({ ...prev, [name]: choice }))}
              />
            )}
            <Button
              disabled={kind === 'ADJUST' && !comparison?.resolved}
              onClick={() => {
                if (kind === 'ADJUST' && !comparison?.resolved) return;
                if (currentAdjustment && comparison?.resolved) {
                  setAdjustBase(currentAdjustment);
                  setAmount(comparison.merged.amount);
                  setDate(comparison.merged.dueDate);
                }
                if (kind === 'COLLECT' && currentDue !== fresh.dueDate) {
                  setCurrentDue(fresh.dueDate ?? '');
                  setNextDue('');
                }
                setVersion(fresh.version);
                setRemaining(fresh.remainingMinor);
                setFresh(null);
                setConfirmed(false);
                writer.acceptFresh();
              }}
            >
              Güncel bilgilerle devam et
            </Button>
          </div>
        )}
      </div>
    </RecordEditorLayout>
  );
}
