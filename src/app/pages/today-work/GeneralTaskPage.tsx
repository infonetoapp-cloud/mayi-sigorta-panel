import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, ChevronRight } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import {
  generalTaskContextSchema,
  generalTaskCommandResultSchema,
  type GeneralTaskCommandResult,
  type GeneralTaskContext,
} from '../../../shared/task-general';
import type { ApiResponse } from '../../../shared/types';
import { istanbulToday } from '../../../shared/customer-profile';
import { Button } from '../../components/ui/button';
import { RecordStatus } from '../../components/ui/record-status';
import { BackLink } from '../../components/layout/BackLink';
import { RENEWALS_HOME } from '../../components/layout/navigation';
import { PageHeader } from '../../components/layout/PageContainer';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { canonicalOccurrence, localOccurrence } from './interaction-model';
import { useWorkReturnTarget } from './work-navigation';
import { WorkStatus } from './work-presentation';
import { SalesIssueSection } from '../sales/SalesIssueSection';
import { isRecoveryAnalysisLocation, RECOVERY_TASK_TITLE } from '../../../shared/renewal-analysis';

type Kind = 'reschedule' | 'complete' | 'cancel';
type Attempt = { kind: Kind; body: string; key: string; result?: GeneralTaskCommandResult };
const labels = {
  reschedule: 'Takip zamanını değiştir',
  complete: 'Takibi tamamla',
  cancel: 'Takibi iptal et',
};
const resultStatuses = { reschedule: 'OPEN', complete: 'COMPLETED', cancel: 'CANCELLED' } as const;
const successMessages = {
  reschedule: 'Takip zamanı güncellendi.',
  complete: 'Müşteri takibi tamamlandı.',
  cancel: 'Müşteri takibi iptal edildi.',
};
const saveLabels = {
  reschedule: 'Takip zamanını kaydet',
  complete: 'Tamamlandığını kaydet',
  cancel: 'İptali kaydet',
};
const reasons = {
  reschedule: [
    ['CALL_AGAIN', 'Tekrar aranacak'],
    ['CUSTOMER_RESPONSE_PENDING', 'Müşterinin yanıtı bekleniyor'],
    ['DOCUMENTS_PENDING', 'Evrak bekleniyor'],
    ['PRICE_REVISION_PENDING', 'Fiyat güncellenecek'],
  ],
  complete: [
    ['COMPLETED', 'Takip tamamlandı'],
    ['DUPLICATE', 'Mükerrer takip'],
    ['NO_FURTHER_CONTACT', 'Tekrar iletişim kurulmayacak'],
  ],
};
const date = (value: string) =>
  new Intl.DateTimeFormat('tr-TR', {
    timeZone: 'Europe/Istanbul',
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(new Date(value));
function GeneralTask({ id }: { id: string }) {
  const route = useLocation();
  const navigate = useNavigate();
  const workReturn = useWorkReturnTarget();
  const editorId = useId();
  const record = useCustomerResource<unknown>(
    `/api/tasks/${encodeURIComponent(id)}/general-context`,
  );
  const decoded = generalTaskContextSchema.safeParse(record.data);
  const current = decoded.success && decoded.data.taskId === id ? decoded.data : null;
  const salesReturn =
    current?.caseId && route.state?.salesOriginCaseId === current.caseId
      ? {
          to: `/sales-cases/${encodeURIComponent(current.caseId)}`,
          state: route.state?.salesOriginState,
          label: 'Teklif çalışmasına dön',
        }
      : undefined;
  const recoveryOrigin = route.state?.recoveryTaskOrigin;
  const recoveryReturn =
    isRecoveryAnalysisLocation(recoveryOrigin?.to) &&
    typeof recoveryOrigin.listPositionKey === 'string' &&
    typeof recoveryOrigin.customerId === 'string' &&
    (!current || current.customerId === recoveryOrigin.customerId)
      ? {
          to: recoveryOrigin.to,
          label: 'Analize dön',
          state: {
            listPositionKey: recoveryOrigin.listPositionKey,
            recoveryReturnCustomer: recoveryOrigin.customerId,
          },
        }
      : undefined;
  const returnTarget = salesReturn ??
    recoveryReturn ??
    workReturn ?? { to: RENEWALS_HOME, label: 'Yenilemelere dön', state: undefined };
  const dueDay = current ? localOccurrence(current.dueAt).slice(0, 10) : '';
  const today = istanbulToday();
  const [mode, setMode] = useState<Kind | null>(null),
    [due, setDue] = useState(''),
    [reason, setReason] = useState('CALL_AGAIN'),
    [notes, setNotes] = useState('');
  const [pending, setPending] = useState<Attempt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState<'unverified' | 'reviewed' | null>(null),
    [message, setMessage] = useState('');
  const [issueRisk, setIssueRisk] = useState({ dirty: false, unresolved: false });
  const [issuedPolicyId, setIssuedPolicyId] = useState<string | null>(null);
  const issueActive = issueRisk.dirty || issueRisk.unresolved;
  const writing = useRef(false),
    conflictRead = useRef<AbortController | null>(null),
    live = useRef(true),
    errorRef = useRef<HTMLParagraphElement>(null),
    formHeading = useRef<HTMLHeadingElement>(null);
  const completeTrigger = useRef<HTMLButtonElement>(null);
  const rescheduleTrigger = useRef<HTMLButtonElement>(null);
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<Kind | null>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      conflictRead.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (mode) formHeading.current?.focus();
  }, [mode]);
  const locked = busy || !!pending;
  const needsReview = conflict === 'unverified';
  const canSave =
    mode === 'reschedule'
      ? current?.canReschedule
      : mode === 'complete'
        ? current?.canComplete
        : current?.canCancel;
  useEffect(() => {
    if (mode || locked || record.loading || !returnFocus.current) return;
    const trigger =
      returnFocus.current === 'complete'
        ? completeTrigger
        : returnFocus.current === 'cancel'
          ? cancelTrigger
          : rescheduleTrigger;
    (trigger.current ?? resultHeading.current)?.focus();
    returnFocus.current = null;
  }, [mode, locked, record.loading]);
  function returnToAnalysis(task: GeneralTaskContext) {
    if (task.title !== RECOVERY_TASK_TITLE || !isRecoveryAnalysisLocation(returnTarget.to))
      return false;
    void navigate(returnTarget.to, {
      replace: true,
      state: {
        listPositionKey: recoveryReturn?.state.listPositionKey,
        recoveryReturnCustomer: task.customerId,
      },
    });
    return true;
  }
  async function refreshConflict(kind: Kind, review: boolean) {
    const controller = new AbortController();
    conflictRead.current?.abort();
    conflictRead.current = controller;
    try {
      const update = await record.prepareUpdate(controller.signal);
      if (!live.current || controller.signal.aborted) return false;
      const latest = generalTaskContextSchema.safeParse(update.data);
      if (!latest.success || latest.data.taskId !== id)
        throw Error('Güncel takip bilgisi doğrulanamadı.');
      const task = latest.data;
      const closed = task.status !== 'OPEN';
      if (closed && returnToAnalysis(task)) return true;
      if (closed || review || kind === 'reschedule') {
        update.apply();
        setConflict(!closed && kind === 'reschedule' ? 'reviewed' : null);
        setError('');
        if (closed) {
          returnFocus.current = kind;
          setMode(null);
          setDue('');
          setNotes('');
        }
        return true;
      }
    } catch (cause) {
      if (review && live.current && !controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Güncel takip bilgisi doğrulanamadı.');
    } finally {
      if (conflictRead.current === controller) conflictRead.current = null;
    }
    return false;
  }
  async function reviewConflict() {
    if (!mode || locked || writing.current) return;
    writing.current = true;
    setBusy(true);
    await refreshConflict(mode, true);
    writing.current = false;
    if (live.current) setBusy(false);
  }
  async function send(attempt: Attempt) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      let accepted = attempt;
      if (!attempt.result) {
        const token = await getCsrfToken();
        const response = await fetch(`/api/tasks/${encodeURIComponent(id)}/${attempt.kind}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': token,
            'idempotency-key': attempt.key,
          },
          body: attempt.body,
        });
        if (!live.current) return;
        const json = (await response.json()) as ApiResponse<unknown>;
        if (!response.ok || !json.success) {
          if (response.status === 401) {
            invalidateCsrfToken();
            document.dispatchEvent(new Event('mayi-session-ended'));
          }
          if (response.status === 403) invalidateCsrfToken();
          const code = !json.success ? json.error.code : 'UNKNOWN';
          const failure = !json.success ? json.error.message : 'Takip yanıtı doğrulanamadı.';
          if (response.status === 409 && code !== 'IDEMPOTENCY_CONFLICT') {
            setPending(null);
            setConflict('unverified');
            const refreshed = await refreshConflict(attempt.kind, false);
            if (!refreshed && live.current) setError(failure);
            return;
          }
          if ([400, 413, 415].includes(response.status)) setPending(null);
          throw Error(failure);
        }
        const result = generalTaskCommandResultSchema.parse(json.data);
        const command = JSON.parse(attempt.body) as {
          expectedTaskVersion: number;
          dueAt?: string;
        };
        if (
          result.taskId !== id ||
          result.taskVersion !== command.expectedTaskVersion + 1 ||
          result.status !== resultStatuses[attempt.kind] ||
          (attempt.kind === 'reschedule' && result.dueAt !== command.dueAt)
        )
          throw Error('İşlem yanıtı gönderilen takiple eşleşmedi.');
        accepted = { ...attempt, result };
        setPending(accepted);
      }
      const result = accepted.result!;
      const proof = generalTaskCommandResultSchema.parse(
        await readCustomerResource(
          `/api/tasks/${encodeURIComponent(id)}/operations/${encodeURIComponent(result.operationId)}`,
        ),
      );
      if (JSON.stringify(proof) !== JSON.stringify(result))
        throw Error('Kayıtlı işlem sonucu eşleşmedi.');
      if (live.current && attempt.kind !== 'reschedule' && current && returnToAnalysis(current))
        return;
      record.reload();
      if (live.current) {
        setPending(null);
        returnFocus.current = attempt.kind;
        setMode(null);
        setDue('');
        setNotes('');
        setConflict(null);
        setMessage(successMessages[attempt.kind]);
      }
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : 'Takip doğrulanamadı.');
    } finally {
      writing.current = false;
      if (live.current) setBusy(false);
    }
  }
  function open(kind: Kind) {
    setMode(kind);
    setError('');
    setConflict(null);
    setReason(kind === 'complete' ? 'COMPLETED' : 'CALL_AGAIN');
    setDue(kind === 'reschedule' && current ? localOccurrence(current.dueAt).slice(0, 16) : '');
    setNotes('');
  }
  function close() {
    if (locked) return;
    returnFocus.current = mode;
    setMode(null);
    setError('');
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (current?.status !== 'OPEN' || !mode || locked || needsReview || !canSave) return;
    const when = mode === 'reschedule' ? canonicalOccurrence(due) : null;
    if (mode === 'reschedule' && !when) {
      setError('Geçerli takip zamanı seçin.');
      return;
    }
    const command = {
      expectedTaskVersion: current.taskVersion,
      notes: notes.trim() || null,
      reasonCode: mode === 'cancel' ? 'NO_LONGER_NEEDED' : reason,
      ...(mode === 'reschedule' ? { dueAt: when } : {}),
    };
    const attempt = { kind: mode, body: JSON.stringify(command), key: crypto.randomUUID() };
    setPending(attempt);
    void send(attempt);
  }
  return (
    <div className="customer-modern general-task-page">
      <CustomerNumberGuard
        protectSearch
        dirty={mode !== null || issueRisk.dirty}
        unresolved={locked || issueRisk.unresolved}
        label="Müşteri takibi"
        returnTarget={{ to: returnTarget.to, state: returnTarget.state ?? {} }}
      />
      {!mode && (
        <>
          <BackLink to={returnTarget.to} state={returnTarget.state}>
            {returnTarget.label}
          </BackLink>
          <PageHeader
            title="Müşteri takibi"
            description={current ? `${current.customerName} · ${current.title}` : undefined}
            status={
              current &&
              (current.status === 'COMPLETED' ? (
                <RecordStatus tone="success">Tamamlandı</RecordStatus>
              ) : current.status === 'CANCELLED' ? (
                <RecordStatus>İptal edildi</RecordStatus>
              ) : (
                <WorkStatus
                  bucket={dueDay < today ? 'OVERDUE' : dueDay === today ? 'TODAY' : 'UPCOMING'}
                />
              ))
            }
            action={
              current?.canComplete &&
              !issueActive && (
                <Button ref={completeTrigger} onClick={() => open('complete')}>
                  Takibi tamamla
                </Button>
              )
            }
          />
        </>
      )}
      {message && (
        <p role="status" className="policy-lifecycle-summary">
          {message}
        </p>
      )}
      {issuedPolicyId && (
        <p role="status">
          Poliçe kaydı doğrulandı ve takip kapatıldı.{' '}
          <Link to={`/policies/${encodeURIComponent(issuedPolicyId)}`}>Poliçeyi aç</Link>
        </p>
      )}
      {record.loading && <p role="status">Takip yükleniyor…</p>}
      {(record.error || (!record.loading && !current)) && (
        <div role="alert">
          <p>{record.error?.message ?? 'Takip bilgisi doğrulanamadı. Yeniden yükleyin.'}</p>
          <Button variant="outline" disabled={locked} onClick={record.reload}>
            Takibi yeniden yükle
          </Button>
        </div>
      )}
      {error && (
        <p className="customer-error" role="alert" ref={errorRef} tabIndex={-1}>
          {error}
        </p>
      )}
      {pending && (
        <div className="policy-lifecycle-summary">
          <p>Sonuç doğrulanana kadar bilgiler korunuyor.</p>
          <Button disabled={busy} onClick={() => void send(pending)}>
            {pending.result ? 'Kaydı kontrol et' : 'Tekrar dene'}
          </Button>
        </div>
      )}
      {busy && <p role="status">Takip kaydı doğrulanıyor…</p>}
      {current && !mode && (
        <>
          <dl className="general-task-facts">
            <div>
              <dt>
                <CalendarClock aria-hidden="true" size={17} /> Takip zamanı · İstanbul
              </dt>
              <dd>
                <time dateTime={current.dueAt}>{date(current.dueAt)}</time>
              </dd>
            </div>
          </dl>
          <section className="general-task-operations" aria-labelledby={editorId + '-operations'}>
            <h2 id={editorId + '-operations'} ref={resultHeading} tabIndex={-1}>
              İşlemler
            </h2>
            {current.canReschedule && !issueActive && (
              <Button ref={rescheduleTrigger} variant="ghost" onClick={() => open('reschedule')}>
                {labels.reschedule} <ChevronRight aria-hidden="true" size={16} />
              </Button>
            )}
            {current.canCancel && !issueActive && (
              <Button ref={cancelTrigger} variant="outline" onClick={() => open('cancel')}>
                {labels.cancel}
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link to={`/customers/${encodeURIComponent(current.customerId)}`}>
                Müşteri profilini aç <ChevronRight aria-hidden="true" size={16} />
              </Link>
            </Button>
            {current.caseId && !salesReturn && (
              <Button asChild variant="ghost">
                <Link to={`/sales-cases/${encodeURIComponent(current.caseId)}`}>
                  Takip detayını aç <ChevronRight aria-hidden="true" size={16} />
                </Link>
              </Button>
            )}
          </section>
          {current.caseId && current.status === 'OPEN' && (
            <SalesIssueSection
              tracking={{ label: current.customerName + ' · ' + current.title }}
              caseId={current.caseId}
              expectedTaskId={current.taskId}
              canOperate={() => !mode && !locked}
              onRisk={setIssueRisk}
              onChanged={(result) => {
                setIssueRisk({ dirty: false, unresolved: false });
                setIssuedPolicyId(result.policyId);
                record.reload();
              }}
            />
          )}
        </>
      )}
      {current && mode && (
        <RecordEditorLayout
          id={editorId}
          title={labels[mode]}
          titleRef={formHeading}
          back="Müşteri takibine dön"
          onBack={close}
          locked={locked}
          context={
            <>
              <p>{current.customerName}</p>
              <p>{current.title}</p>
            </>
          }
        >
          <form
            className="customer-edit-form sales-case-form"
            aria-label={labels[mode]}
            method="post"
            action={`/api/tasks/${encodeURIComponent(id)}/${mode}`}
            onSubmit={submit}
          >
            {needsReview && !busy && (
              <div className="policy-lifecycle-summary">
                <p>Taslağınız korundu. Kaydetmeden önce güncel takibi kontrol edin.</p>
                <Button variant="outline" disabled={locked} onClick={() => void reviewConflict()}>
                  Güncel takibi kontrol et
                </Button>
              </div>
            )}
            {mode === 'reschedule' && conflict === 'reviewed' && (
              <div className="policy-lifecycle-summary" role="status">
                <p>
                  Kayıtlı takip zamanı · İstanbul{' '}
                  <strong>
                    <time dateTime={current.dueAt}>{date(current.dueAt)}</time>
                  </strong>
                </p>
                <p>Girdiğiniz saat henüz kaydedilmedi. Uygulamak için tekrar kaydedin.</p>
              </div>
            )}
            <fieldset disabled={locked || needsReview}>
              <legend>Takip bilgileri</legend>
              {mode === 'reschedule' && (
                <>
                  <label htmlFor="general-due">Yeni takip zamanı · İstanbul (zorunlu)</label>
                  <input
                    id="general-due"
                    name="dueAt"
                    type="datetime-local"
                    required
                    value={due}
                    onChange={(e) => {
                      setDue(e.target.value);
                      setError('');
                    }}
                  />
                </>
              )}
              {mode !== 'cancel' && (
                <fieldset className="general-task-options">
                  <legend>{mode === 'complete' ? 'Tamamlama nedeni' : 'Takip nedeni'}</legend>
                  {reasons[mode].map(([value, label]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="reasonCode"
                        value={value}
                        required
                        checked={reason === value}
                        onChange={() => setReason(value!)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <label htmlFor="general-notes">Kısa not (isteğe bağlı)</label>
              <textarea
                id="general-notes"
                name="notes"
                maxLength={500}
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
              <div className="policy-lifecycle-summary">
                <strong>{current.customerName}</strong>
                <p>
                  {mode === 'complete'
                    ? 'Bu müşteri takibi tamamlandı olarak kaydedilecek.'
                    : mode === 'cancel'
                      ? 'Bu takip açık takip listesinden kalkacak ve müşteri satırında “İptal edildi” yazacak.'
                      : canonicalOccurrence(due)
                        ? 'Yeni takip: ' + date(canonicalOccurrence(due)!)
                        : 'Yeni takip zamanını seçin.'}
                </p>
              </div>
            </fieldset>
            <div className="customer-form-actions record-editor-actions">
              <Button
                type="submit"
                variant={mode === 'cancel' ? 'danger' : 'default'}
                disabled={locked || needsReview || !canSave}
              >
                {saveLabels[mode]}
              </Button>
              <Button variant="outline" disabled={locked} onClick={close}>
                Vazgeç
              </Button>
            </div>
          </form>
        </RecordEditorLayout>
      )}
    </div>
  );
}
export default function GeneralTaskPage() {
  const { taskId } = useParams();
  return taskId ? <GeneralTask key={taskId} id={taskId} /> : null;
}
