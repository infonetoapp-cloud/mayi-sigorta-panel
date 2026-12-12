import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronDown, Plus, RefreshCw } from 'lucide-react';
import type {
  ApiResponse,
  ClosedTaskInfo,
  RenewalTaskReplacementCompletionDto,
  TodayTaskDto,
} from '../../../shared/types';
import { linkedInteractionNoteId } from '../../../shared/renewal-interaction';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { renewalFollowupContextFor } from './task-queue-read-schema';
import { FollowupTimeChoices, availableFollowupPresets } from './FollowupTimeChoices';
import {
  canonicalOccurrence,
  closedTaskMessage,
  localOccurrence,
  interactionTime,
  interactionOutcomes,
  interactionChannels,
  type InteractionHistory,
  type InteractionOutcome,
  type InteractionChannel,
  type InteractionRisk,
} from './interaction-model';
interface Payload {
  outcome: InteractionOutcome;
  channel: InteractionChannel;
  occurredAt: string;
  companyContactId: string | null;
  note: string | null;
  followup?: {
    taskId: string;
    expectedRenewalVersion: number;
    expectedTaskVersion: number;
    replacementDueAt: string;
  };
}
export type InteractionFollowupTask = Pick<
  TodayTaskDto,
  'taskId' | 'taskVersion' | 'renewalVersion'
> &
  Partial<Pick<TodayTaskDto, 'dueAt'>>;
interface Attempt {
  url: string;
  method: 'POST';
  body: string;
  key: string;
}
interface Result {
  interactionId: string;
  renewalId: string;
  outcome: string;
  occurredAt: string;
  followup?: RenewalTaskReplacementCompletionDto;
}
function matchesFollowup(receipt: Result, requested: Payload['followup']) {
  const plan = receipt.followup;
  if (!requested) return plan === undefined;
  return (
    !!plan &&
    plan.renewalId === receipt.renewalId &&
    plan.completedTaskId === requested.taskId &&
    plan.completedTaskVersion === requested.expectedTaskVersion + 1 &&
    plan.renewalVersion === requested.expectedRenewalVersion &&
    plan.replacementDueAt === requested.replacementDueAt &&
    typeof plan.replacementTaskId === 'string' &&
    !!plan.replacementTaskId &&
    plan.replacementTaskId !== plan.completedTaskId &&
    plan.replacementTaskVersion === 1
  );
}
/** "09.12 14:32" from a local datetime-local value; the summary says what will be saved. */
const occurrenceLabel = (value: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
    ? `${value.slice(8, 10)}.${value.slice(5, 7)} ${value.slice(11, 16)}`
    : 'şimdi';
const recordedOutcomes: Record<InteractionOutcome, string> = {
  CONTACT_CONFIRMED: 'Görüşüldü',
  ATTEMPT_NO_RESPONSE: 'Ulaşılamadı',
  NOTE: 'Yalnız not',
};
function displayHistory(rows: InteractionHistory['interactions']) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const linked = new Set<string>();
  return rows
    .map((row) => {
      const note = byId.get(linkedInteractionNoteId(row.id));
      if (
        row.outcome === 'NOTE' ||
        note?.outcome !== 'NOTE' ||
        note.occurred_at !== row.occurred_at
      )
        return row;
      linked.add(note.id);
      return { ...row, note: note.note };
    })
    .filter((row) => !linked.has(row.id))
    .reverse();
}

function InteractionTimeline({ rows }: { rows: InteractionHistory['interactions'] }) {
  return (
    <ul className="interaction-timeline" aria-label="İletişim geçmişi">
      {rows.map((row) => {
        const timestamp = interactionTime(row.occurred_at);
        const contactName = row.company_contact_name?.trim();
        return (
          <li key={row.id}>
            <strong>{interactionOutcomes[row.outcome ?? ''] ?? 'Sonuç bilgisi bulunmuyor'}</strong>
            {contactName && (
              <p className="interaction-entry-contact">
                <span>İrtibat</span>
                <strong>{contactName}</strong>
              </p>
            )}
            <p className="interaction-entry-meta">
              <span>{interactionChannels[row.channel ?? ''] ?? 'Kanal bilgisi bulunmuyor'}</span>
              {timestamp ? (
                <time dateTime={row.occurred_at!}>{timestamp}</time>
              ) : (
                <span>Tarih bilgisi bulunmuyor</span>
              )}
            </p>
            <p>Kaydeden: {row.author_name?.trim() || 'Çalışan adı mevcut değil'}</p>
            {typeof row.note === 'string' && row.note.trim() && (
              <p className="interaction-note">{row.note}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
export function RenewalInteractionsSection({
  renewalId,
  onRiskChange,
  followupTask,
  onFollowupSaved,
  onContinueToOffer,
  onOpenOutcome,
  followupLatest,
  between,
  inlineForm,
  disabled = false,
  submitBlockedReason,
  initialHistory,
  recordName,
  readOnly = false,
  quickNote = false,
  onQuickDone,
}: {
  renewalId: string;
  onRiskChange: (risk: InteractionRisk) => void;
  followupTask?: InteractionFollowupTask;
  onFollowupSaved?: (message: string) => void;
  onContinueToOffer?: () => void;
  /** Opens the renewal result (policy / not renewed) next to the call record. */
  onOpenOutcome?: () => void;
  /** Quick follow-up choices at or after this instant are hidden (policy end). */
  followupLatest?: string | null;
  /** Inline only: content shown between the call notes and the next-call choice (offer amounts). */
  between?: ReactNode;
  /** Keep the call form open on the screen even while next-call planning is unavailable. */
  inlineForm?: boolean;
  disabled?: boolean;
  /** Inline only: why Kaydet is unavailable right now (an unsaved amount, for example). */
  submitBlockedReason?: string;
  initialHistory?: InteractionHistory | null;
  recordName?: string;
  readOnly?: boolean;
  quickNote?: boolean;
  onQuickDone?: (message?: string) => void;
}) {
  const url = `/api/renewals/${encodeURIComponent(renewalId)}/interactions`;
  const editorId = useId();
  const formId = editorId + '-form';
  // The call form of an open follow-up; rendered beside the offer amounts, not inside an editor.
  // With an open follow-up the call record is the screen's main form: always open, no extra click.
  const inline = (inlineForm ?? !!followupTask) && !quickNote && !readOnly;
  const currentFollowup = useRef(followupTask);
  currentFollowup.current = followupTask;
  const [data, setData] = useState<InteractionHistory | null>(initialHistory ?? null),
    [opened, setOpened] = useState(false),
    [busy, setBusy] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [blocked, setBlocked] = useState(initialHistory === null),
    [mustRefresh, setMustRefresh] = useState(false),
    [comparison, setComparison] = useState(false),
    [pristine, setPristine] = useState(true),
    [planTouched, setPlanTouched] = useState(false),
    [needsRead, setNeedsRead] = useState(false),
    [pending, setPending] = useState<Attempt | null>(null),
    [error, setError] = useState(
      initialHistory === null ? 'Görüşme geçmişi görüntülenemiyor.' : '',
    ),
    [success, setSuccess] = useState(''),
    [offerNext, setOfferNext] = useState(false);
  const [outcome, setOutcome] = useState<InteractionOutcome | ''>(''),
    [channel, setChannel] = useState<InteractionChannel | ''>(''),
    [occurred, setOccurred] = useState(''),
    [contact, setContact] = useState(''),
    [note, setNote] = useState(''),
    [planFollowup, setPlanFollowup] = useState(false),
    [followupDue, setFollowupDue] = useState(''),
    [followupSnapshot, setFollowupSnapshot] = useState<InteractionFollowupTask>(),
    [followupUnavailable, setFollowupUnavailable] = useState(false);
  const epoch = useRef(0),
    readGeneration = useRef(0),
    reader = useRef<AbortController | null>(null),
    csrfReaders = useRef(new Set<AbortController>()),
    saving = useRef(false),
    completed = useRef<{ id: string; payload: Payload } | null>(null),
    sectionHeading = useRef<HTMLHeadingElement>(null),
    editorHeading = useRef<HTMLHeadingElement>(null),
    captureButton = useRef<HTMLButtonElement>(null),
    feedback = useRef<HTMLParagraphElement>(null),
    restoreFocus = useRef(false);
  const quickStarted = useRef(false);
  useEffect(() => {
    if (!quickNote) {
      quickStarted.current = false;
      return;
    }
    if (readOnly || !data || blocked || quickStarted.current) return;
    quickStarted.current = true;
    setOutcome('NOTE');
    setChannel('OTHER');
    setPlanFollowup(false);
    setContact('');
    setOccurred(localOccurrence(new Date().toISOString()));
    setOpened(true);
  }, [blocked, data, quickNote, readOnly]);
  const risk: InteractionRisk = needsRead
    ? 'saved-unread'
    : pending || (busy && opened)
      ? 'uncertain'
      : opened && !(inline && pristine)
        ? 'draft'
        : 'clean';
  useEffect(() => {
    onRiskChange(risk);
  }, [risk, onRiskChange]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (risk !== 'clean') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [risk]);
  useEffect(() => {
    if (inline && opened && !restoreFocus.current) return;
    if (opened || restoreFocus.current) {
      restoreFocus.current = false;
      const target = opened
        ? editorHeading.current
        : (captureButton.current ?? sectionHeading.current);
      target?.focus({ preventScroll: !opened });
    }
  }, [opened]);
  useEffect(() => {
    if (opened && error) feedback.current?.focus();
  }, [opened, error]);
  useEffect(() => {
    if (initialHistory === undefined) void load('initial');
    return () => {
      epoch.current++;
      readGeneration.current++;
      reader.current?.abort();
      for (const c of csrfReaders.current) c.abort();
      onRiskChange('clean');
    };
  }, []);
  useEffect(() => {
    if (initialHistory !== null) return;
    setData(null);
    setBlocked(true);
    setError('Görüşme geçmişi görüntülenemiyor.');
  }, [initialHistory]);
  async function load(mode: 'initial' | 'refresh' | 'readback') {
    const view = epoch.current,
      request = ++readGeneration.current;
    reader.current?.abort();
    const c = new AbortController();
    reader.current = c;
    setRefreshing(mode === 'refresh');
    setBusy(true);
    setError('');
    try {
      const fresh = await readCustomerResource<InteractionHistory>(url, c.signal);
      if (view !== epoch.current || request !== readGeneration.current) return;
      if (
        !Array.isArray(fresh.interactions) ||
        !Array.isArray(fresh.companyContacts) ||
        !['INDIVIDUAL', 'COMPANY'].includes(fresh.customerType)
      )
        throw new CustomerReadError(500);
      if (completed.current) {
        const proof = completed.current,
          row = fresh.interactions.find((item) => item.id === proof.id),
          p = proof.payload;
        const linkedNote =
          p.outcome !== 'NOTE' && p.note
            ? fresh.interactions.find((item) => item.id === linkedInteractionNoteId(proof.id))
            : undefined;
        if (
          !row ||
          row.outcome !== p.outcome ||
          row.channel !== p.channel ||
          row.occurred_at !== p.occurredAt ||
          (row.company_contact_id ?? null) !== p.companyContactId ||
          (row.note ?? null) !== (p.outcome === 'NOTE' ? p.note : null) ||
          (p.outcome !== 'NOTE' &&
            p.note !== null &&
            (linkedNote?.outcome !== 'NOTE' ||
              linkedNote.channel !== 'OTHER' ||
              linkedNote.occurred_at !== p.occurredAt ||
              (linkedNote.company_contact_id ?? null) !== p.companyContactId ||
              linkedNote.note !== p.note))
        )
          throw new Error('READBACK_PROOF_MISSING');
      }
      setData(fresh);
      setBlocked(false);
      setMustRefresh(false);
      if (completed.current) {
        const plan = completed.current.payload.followup;
        setOfferNext(!plan && completed.current.payload.outcome === 'CONTACT_CONFIRMED');
        const message = plan
          ? `Görüşme kaydedildi. Sonraki arama: ${interactionTime(plan.replacementDueAt)}.`
          : 'Görüşme kaydedildi.';
        completed.current = null;
        setNeedsRead(false);
        setOpened(false);
        setComparison(false);
        setSuccess(message);
        restoreFocus.current = true;
        onRiskChange('clean');
        if (plan) onFollowupSaved?.(message);
        if (quickNote) onQuickDone?.('Not kaydedildi.');
      } else if (mode === 'refresh' && opened && mustRefresh) {
        if (planFollowup) {
          const current = await readCustomerResource(
            `/api/renewals/${encodeURIComponent(renewalId)}/operation-context`,
            c.signal,
            renewalFollowupContextFor(renewalId),
          ).catch(() => undefined);
          if (view !== epoch.current || request !== readGeneration.current) return;
          const matching =
            current && current.taskId === followupSnapshot?.taskId && !current.needsReassignment
              ? current
              : undefined;
          setFollowupSnapshot(matching);
          setFollowupUnavailable(!matching);
        }
        setComparison(true);
      }
    } catch (cause) {
      if (c.signal.aborted || view !== epoch.current || request !== readGeneration.current) return;
      const denied =
        cause instanceof CustomerReadError && [400, 401, 403, 404, 409].includes(cause.status);
      if (denied) {
        setData(null);
        setBlocked(true);
        setMustRefresh(true);
      }
      setError(
        completed.current
          ? 'Kayıt kabul edildi; iletişim geçmişi henüz doğrulanamadı. Yalnız sonucu kontrol edin; kayıt yeniden gönderilmeyecek.'
          : denied
            ? 'İletişim bilgilerine erişilemiyor. Taslak güvenli olduğu sürece yalnız bu ekranın belleğinde korunur; güncel yetkili okuma olmadan yeniden gönderilemez.'
            : 'İletişim geçmişi yüklenemedi. Yeniden okuyun.',
      );
    } finally {
      if (view === epoch.current && request === readGeneration.current) {
        setRefreshing(false);
        setBusy(false);
      }
    }
  }
  async function send(attempt: Attempt) {
    if (saving.current || blocked || mustRefresh || needsRead) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    onRiskChange('uncertain');
    const view = epoch.current;
    try {
      const c = new AbortController();
      csrfReaders.current.add(c);
      let csrf: string;
      try {
        csrf = await getCsrfToken(c.signal);
      } finally {
        csrfReaders.current.delete(c);
      }
      if (view !== epoch.current) return;
      // Do not pretend aborting the UI cancels a POST already received by the server.
      const r = await fetch(attempt.url, {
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
      if (r.status === 401) {
        parseAppError(401);
        setBlocked(true);
        setMustRefresh(true);
        setData(null);
        setError('Oturum sona erdi. Yeniden giriş yapın.');
        return;
      }
      const envelope = (await r.json().catch(() => null)) as ApiResponse<Result> | null;
      if (view !== epoch.current) return;
      if (!r.ok) {
        if (r.status >= 500 || r.status === 429 || r.status === 408) throw new Error('UNCERTAIN');
        setPending(null);
        const info = parseAppError(
          r.status,
          envelope && !envelope.success ? envelope.error : undefined,
        );
        if (r.status === 403) invalidateCsrfToken();
        const planned = Boolean((JSON.parse(attempt.body) as Payload).followup);
        if ([403, 404].includes(r.status) && !planned) {
          setData(null);
          setBlocked(true);
          setMustRefresh(true);
        }
        if (r.status === 409 || (planned && [403, 404].includes(r.status))) {
          setMustRefresh(true);
          setComparison(false);
        }
        const closedTask =
          r.status === 409 && envelope && !envelope.success ? envelope.error.closedTask : undefined;
        setError(
          closedTask
            ? `${closedTaskMessage(closedTask)} Görüşme notunuz duruyor; güncel takibi açıp yeniden kaydedin.`
            : planned && [403, 404, 409].includes(r.status)
              ? 'Bu takip az önce değişti; görüşme kaydedilmedi. Yazdıklarınız duruyor. Güncel hâlini görmek için aşağıdaki düğmeyi kullanın.'
              : r.status === 409
                ? 'Bu kayıt az önce değişti. Yazdıklarınız duruyor; güncel hâlini görüp yeniden kaydedin.'
                : info.message,
        );
        return;
      }
      const payload = JSON.parse(attempt.body) as Payload;
      if (
        !envelope?.success ||
        envelope.data.renewalId !== renewalId ||
        typeof envelope.data.interactionId !== 'string' ||
        envelope.data.outcome !== payload.outcome ||
        envelope.data.occurredAt !== payload.occurredAt ||
        !matchesFollowup(envelope.data, payload.followup)
      )
        throw new Error('UNCERTAIN');
      completed.current = {
        id: envelope.data.interactionId,
        payload,
      };
      setPending(null);
      setNeedsRead(true);
      onRiskChange('saved-unread');
      await load('readback');
    } catch {
      if (view === epoch.current) {
        setPending(attempt);
        setError(
          'Bağlantı kesildi; kaydın ulaşıp ulaşmadığı belli değil. "Yeniden dene" aynı kaydı ikinci kez oluşturmaz.',
        );
      }
    } finally {
      saving.current = false;
      if (view === epoch.current) setBusy(false);
    }
  }
  const locked = busy || blocked || mustRefresh || !!pending || needsRead;
  const inlineEditor = inline && !!data && !blocked && opened;
  const history = data ? displayHistory(data.interactions) : [];
  async function readClosure(taskId: string) {
    try {
      const result = await readCustomerResource<{ closedTask: ClosedTaskInfo | null }>(
        `/api/renewals/${encodeURIComponent(renewalId)}/tasks/${encodeURIComponent(taskId)}/closure`,
      );
      const closed = result?.closedTask;
      return closed && typeof closed.closedAt === 'string' ? closed : null;
    } catch {
      return null;
    }
  }
  async function freshFollowup(snapshot: InteractionFollowupTask) {
    // Another save on this screen (an offer amount, for example) may have moved the versions.
    // Use them only while the follow-up is still the one on screen with the same time.
    const shown = currentFollowup.current;
    const fresh = await readCustomerResource(
      `/api/renewals/${encodeURIComponent(renewalId)}/operation-context`,
      undefined,
      renewalFollowupContextFor(renewalId),
    );
    const expected = shown?.taskId === snapshot.taskId ? shown : snapshot;
    if (
      !fresh ||
      fresh.needsReassignment ||
      fresh.taskId !== expected.taskId ||
      (expected.dueAt !== undefined && fresh.dueAt !== expected.dueAt)
    )
      return { changed: fresh?.dueAt ?? null } as const;
    return {
      task: {
        taskId: fresh.taskId,
        taskVersion: fresh.taskVersion,
        renewalVersion: fresh.renewalVersion,
      },
    } as const;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || saving.current || !data) return;
    const timestamp = canonicalOccurrence(occurred),
      companyContactId = data.customerType === 'COMPANY' && !quickNote ? contact : null;
    if (!outcome) return setError('Görüşme sonucunu seçin.');
    if (!channel) return setError('İletişim kanalını seçin.');
    if (!timestamp) return setError('Geçerli bir tarih ve saat girin (İstanbul saati).');
    if (
      data.customerType === 'COMPANY' &&
      !quickNote &&
      !data.companyContacts.some((row) => row.id === contact)
    )
      return setError('Aktif bir irtibat kişisi seçin.');
    if (note.trim().length > 1000) return setError('Not en fazla 1000 karakter olabilir.');
    if (outcome === 'NOTE' && (!note.trim() || note.trim().length > 1000 || channel !== 'OTHER'))
      return setError('Notu yazın. En fazla 1000 karakter kullanabilirsiniz.');
    let followup: Payload['followup'];
    if (planFollowup) {
      const due = canonicalOccurrence(followupDue);
      if (!due || Date.parse(due) <= Date.now())
        return setError('Sonraki arama için ileri bir tarih ve saat seçin.');
      if (!followupSnapshot || !followupTask)
        return setError(
          'Sonraki arama planlanamıyor. Görüşmeyi kaydetmek için "Tarih değişmesin" seçin.',
        );
      saving.current = true;
      setBusy(true);
      setError('');
      const view = epoch.current;
      let checked: Awaited<ReturnType<typeof freshFollowup>> | undefined;
      try {
        checked = await freshFollowup(followupSnapshot);
      } catch {
        checked = undefined;
      } finally {
        saving.current = false;
        if (view === epoch.current) setBusy(false);
      }
      if (view !== epoch.current) return;
      if (!checked) return setError('Takip bilgisi okunamadı. Yeniden kaydetmeyi deneyin.');
      if (!('task' in checked) || !checked.task) {
        setFollowupUnavailable(true);
        const closed = await readClosure(followupSnapshot.taskId);
        if (view !== epoch.current) return;
        if (closed)
          return setError(
            `${closedTaskMessage(closed)} Görüşme notunuz duruyor: "Tarih değişmesin" ile kaydedin ya da listeye dönüp güncel takibi açın.`,
          );
        const moved = interactionTime(checked.changed);
        return setError(
          `Bu takip az önce değişti${moved ? ` (yeni zaman: ${moved})` : ''}. Görüşmeyi kaydetmek için "Tarih değişmesin" seçin ya da listeye dönüp güncel takibi açın.`,
        );
      }
      followup = {
        taskId: checked.task.taskId,
        expectedRenewalVersion: checked.task.renewalVersion,
        expectedTaskVersion: checked.task.taskVersion,
        replacementDueAt: due,
      };
    }
    const payload: Payload = {
      outcome,
      channel,
      occurredAt: timestamp,
      companyContactId,
      note: note.trim() || null,
      ...(followup ? { followup } : {}),
    };
    void send({
      url,
      method: 'POST',
      body: JSON.stringify(payload),
      key: crypto.randomUUID(),
    });
  }
  function edited() {
    setPristine(false);
    setError('');
    setSuccess('');
    onRiskChange('draft');
  }
  function proposeFollowup(enabled: boolean, reset = false) {
    const due = enabled
      ? (!reset && followupDue) || availableFollowupPresets(followupLatest)[0]?.value
      : undefined;
    setPlanFollowup(!!due);
    setFollowupSnapshot(due ? followupTask : undefined);
    if (reset || due) setFollowupDue(due ?? '');
  }
  function startEditor() {
    if (!data) return;
    const plan = inline && !!followupTask;
    setOpened(true);
    setPristine(true);
    setPlanTouched(false);
    setOutcome('');
    setChannel('PHONE');
    setNote('');
    proposeFollowup(plan, true);
    setFollowupUnavailable(false);
    setContact(
      data.customerType === 'COMPANY'
        ? (data.companyContacts.find((person) => person.isPrimary === true)?.id ?? '')
        : '',
    );
    setOccurred(localOccurrence(new Date().toISOString()));
    setComparison(false);
    setError('');
    if (!inline) {
      setSuccess('');
      onRiskChange('draft');
    }
  }
  useEffect(() => {
    if (inline && data && !blocked && !opened && !needsRead && !pending && !mustRefresh)
      startEditor();
  }, [inline, data, blocked, opened, needsRead, pending, mustRefresh]);
  useEffect(() => {
    // Planning became unavailable (another follow-up action is open): drop the untouched proposal.
    if (!followupTask && planFollowup && !planTouched) {
      setPlanFollowup(false);
      setFollowupSnapshot(undefined);
    }
  }, [followupTask, planFollowup, planTouched]);
  function choosePlan(value: string) {
    setPlanTouched(true);
    setPristine(false);
    setError('');
    setFollowupUnavailable(false);
    setPlanFollowup(!!value);
    setFollowupSnapshot(value ? followupTask : undefined);
    if (value) setFollowupDue(value);
    onRiskChange('draft');
  }
  function closeEditor() {
    if (inline) {
      setMustRefresh(false);
      startEditor();
      onRiskChange('clean');
      return;
    }
    setOpened(false);
    setMustRefresh(false);
    setComparison(false);
    setError('');
    restoreFocus.current = true;
    onRiskChange('clean');
    if (quickNote) onQuickDone?.();
  }
  return (
    <section
      className="renewal-interactions"
      data-editing={opened || undefined}
      aria-label="Yenileme iletişim geçmişi ve kaydı"
    >
      <div className="interaction-section-heading" hidden={opened}>
        <h3 ref={sectionHeading} tabIndex={-1}>
          Görüşme kaydı
        </h3>
        {data && !readOnly && !blocked && !opened && !needsRead && (
          <Button ref={captureButton} disabled={locked} onClick={startEditor}>
            <Plus aria-hidden="true" />
            İletişim kaydı ekle
          </Button>
        )}
      </div>
      {busy && (
        <span
          className="interaction-read-progress"
          role="status"
          aria-label={
            refreshing
              ? 'İletişim geçmişi yenileniyor'
              : opened
                ? 'İletişim işlemi sürüyor'
                : 'İletişim yükleniyor'
          }
        >
          {refreshing
            ? 'İletişim geçmişi yenileniyor…'
            : opened
              ? 'Kaydediliyor…'
              : 'Görüşme kayıtları yükleniyor…'}
        </span>
      )}
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
      {success && (
        <div className="today-next-step">
          <p role="status" data-tone="positive">
            {success}
          </p>
          {offerNext && onContinueToOffer && !inline && (
            <Button variant="outline" onClick={onContinueToOffer}>
              Teklif kaydına geç
            </Button>
          )}
        </div>
      )}
      {pending && (
        <Button variant="outline" disabled={busy || blocked} onClick={() => void send(pending)}>
          Yeniden dene
        </Button>
      )}
      {needsRead ? (
        <Button variant="outline" disabled={busy} onClick={() => void load('readback')}>
          Geçmişi yenile
        </Button>
      ) : (
        (mustRefresh || (error && !data)) && (
          <Button
            variant="outline"
            disabled={busy || !!pending}
            onClick={() => void load('refresh')}
          >
            {mustRefresh ? 'Güncel hâlini göster' : 'İletişim geçmişini yenile'}
          </Button>
        )
      )}
      {opened && !refreshing && (pending || busy || needsRead) && (
        <p>Kaydedilirken bu ekranda kalın.</p>
      )}
      {inlineEditor && (
        <h3 id={editorId} ref={editorHeading} tabIndex={-1} className="sr-only">
          Görüşme sonrası
        </h3>
      )}
      {inlineEditor && (
        <form
          id={formId}
          className="interaction-form interaction-capture"
          aria-label={quickNote ? 'Yeni not' : 'Yeni iletişim kaydı'}
          noValidate
          onSubmit={submit}
        >
          <fieldset disabled={locked || disabled}>
            <div className="interaction-field" hidden={quickNote}>
              <span id={editorId + '-outcome'} className="interaction-field-label">
                Görüşme sonucu
              </span>
              <div
                role="radiogroup"
                aria-labelledby={editorId + '-outcome'}
                className="interaction-outcome-choices"
              >
                {(Object.entries(recordedOutcomes) as [InteractionOutcome, string][]).map(
                  ([value, label]) => (
                    <label key={value} className="interaction-outcome-choice">
                      <input
                        type="radio"
                        name={editorId + '-outcome-choice'}
                        value={value}
                        checked={outcome === value}
                        onChange={() => {
                          edited();
                          setOutcome(value);
                          if (value === 'NOTE') setChannel('OTHER');
                          else if (outcome === 'NOTE') setChannel('PHONE');
                          if (!planTouched && followupTask && inline) {
                            proposeFollowup(value !== 'NOTE');
                          }
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  ),
                )}
              </div>
            </div>
            {data.customerType === 'COMPANY' && !quickNote && (
              <div className="interaction-field">
                <label htmlFor="interaction-contact">İrtibat kişisi</label>
                <select
                  id="interaction-contact"
                  value={contact}
                  onChange={(event) => {
                    edited();
                    setContact(event.target.value);
                  }}
                >
                  <option value="">İrtibat kişisi seçin</option>
                  {contact && !data.companyContacts.some((row) => row.id === contact) && (
                    <option value={contact} disabled>
                      Önceki irtibat artık aktif değil
                    </option>
                  )}
                  {data.companyContacts.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.displayName}
                      {row.isPrimary === true ? ' · Ana irtibat' : ''}
                      {row.role ? ' · ' + row.role : ''}
                    </option>
                  ))}
                </select>
                {!data.companyContacts.length && (
                  <p>Bu müşterinin aktif irtibat kişisi bulunmuyor.</p>
                )}
              </div>
            )}
            <div className="interaction-field">
              <label htmlFor="interaction-note">
                {outcome === 'NOTE' ? 'Not' : 'Not (isteğe bağlı)'}
              </label>
              <textarea
                id="interaction-note"
                maxLength={1000}
                rows={3}
                value={note}
                onChange={(event) => {
                  setError('');
                  setNote(event.target.value);
                  if (pristine) {
                    setPristine(false);
                    onRiskChange('draft');
                  }
                }}
              />
            </div>
            <details
              hidden={quickNote}
              className="interaction-settings"
              open={comparison || undefined}
            >
              <summary>
                <span>
                  {outcome === 'NOTE'
                    ? `Kayıt zamanı · ${occurrenceLabel(occurred)} (değiştir)`
                    : `${interactionChannels[channel] || 'Kanal seçilmedi'} · ${occurrenceLabel(occurred)} (değiştir)`}
                </span>
                <ChevronDown aria-hidden="true" />
              </summary>
              <div className="interaction-settings-fields">
                {outcome !== 'NOTE' && (
                  <div className="interaction-field">
                    <label htmlFor="interaction-channel">İletişim kanalı</label>
                    <select
                      id="interaction-channel"
                      value={channel}
                      onChange={(event) => {
                        edited();
                        setChannel(event.target.value as InteractionChannel | '');
                      }}
                    >
                      <option value="">Kanal seçin</option>
                      {Object.entries(interactionChannels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="interaction-field">
                  <label htmlFor="interaction-occurred">Gerçekleşme zamanı (İstanbul)</label>
                  <Input
                    id="interaction-occurred"
                    type="datetime-local"
                    step="1"
                    value={occurred}
                    onChange={(event) => {
                      edited();
                      setOccurred(event.target.value);
                    }}
                  />
                </div>
              </div>
            </details>
          </fieldset>
        </form>
      )}
      {/* One fixed place: offer amounts stay mounted while the call form loads or reopens. */}
      {between}
      {inlineEditor && (
        <div className="interaction-form interaction-capture interaction-capture-finish">
          <fieldset disabled={locked || disabled}>
            {comparison && (
              <p role="status">
                Bu kayıt az önce değişti. Güncel hâlini gösteriyoruz; kontrol edip yeniden kaydedin.
              </p>
            )}
            {(followupTask || planFollowup) && (
              <div className="interaction-field interaction-followup-choice">
                <FollowupTimeChoices
                  id="interaction-followup-due"
                  label="Sonraki arama"
                  none="Tarih değişmesin"
                  latest={followupLatest}
                  value={planFollowup ? followupDue : ''}
                  onChange={choosePlan}
                />
                <small>
                  {followupUnavailable
                    ? 'Bu takip değişti. Görüşmeyi kaydetmek için "Tarih değişmesin" seçin.'
                    : planFollowup
                      ? 'Kaydedince bu takip kapanır, seçtiğiniz zamanda yeni arama açılır.'
                      : 'Takip zamanı aynı kalır.'}
                </small>
              </div>
            )}
          </fieldset>
          <div className="interaction-actions record-editor-actions">
            <Button
              type="submit"
              form={inline ? formId : undefined}
              disabled={locked || (inline && (disabled || !!submitBlockedReason))}
            >
              {quickNote ? 'Notu kaydet' : inline ? 'Kaydet' : 'İletişim kaydını kaydet'}
            </Button>
            {(!inline || !pristine) && (
              <Button
                variant="outline"
                disabled={busy || !!pending || needsRead}
                onClick={closeEditor}
              >
                {inline ? 'Temizle' : 'Vazgeç'}
              </Button>
            )}
          </div>
          {inline && submitBlockedReason && <p role="status">{submitBlockedReason}</p>}
          {inline && (onContinueToOffer || onOpenOutcome) && (
            <div className="interaction-next-steps" aria-label="Diğer işlemler">
              {onContinueToOffer && (
                <Button variant="outline" onClick={onContinueToOffer}>
                  Teklif tutarı gir
                </Button>
              )}
              {onOpenOutcome && (
                <Button variant="outline" onClick={onOpenOutcome}>
                  Sonucu kaydet (poliçe / yenilenmedi)
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {data && !blocked && (
        <>
          {opened && !inline && (
            <RecordEditorLayout
              id={editorId}
              title={quickNote ? 'Not ekle' : 'İletişim kaydı ekle'}
              titleRef={editorHeading}
              back={quickNote ? 'Notu kapat' : 'Görüşmelere dön'}
              onBack={closeEditor}
              locked={busy || !!pending || needsRead}
              context={<p>{recordName ?? 'Yenileme görüşmesi'}</p>}
            >
              <form
                className="interaction-form interaction-capture"
                aria-label={quickNote ? 'Yeni not' : 'Yeni iletişim kaydı'}
                noValidate
                onSubmit={submit}
              >
                <fieldset disabled={locked}>
                  <div className="interaction-field" hidden={quickNote}>
                    <span id={editorId + '-outcome'} className="interaction-field-label">
                      Görüşme sonucu
                    </span>
                    <div
                      role="radiogroup"
                      aria-labelledby={editorId + '-outcome'}
                      className="interaction-outcome-choices"
                    >
                      {(Object.entries(recordedOutcomes) as [InteractionOutcome, string][]).map(
                        ([value, label]) => (
                          <label key={value} className="interaction-outcome-choice">
                            <input
                              type="radio"
                              name={editorId + '-outcome-choice'}
                              value={value}
                              checked={outcome === value}
                              onChange={() => {
                                edited();
                                setOutcome(value);
                                if (value === 'NOTE') setChannel('OTHER');
                                else if (outcome === 'NOTE') setChannel('PHONE');
                                if (!planTouched && followupTask && inline) {
                                  proposeFollowup(value !== 'NOTE');
                                }
                              }}
                            />
                            <span>{label}</span>
                          </label>
                        ),
                      )}
                    </div>
                  </div>
                  {data.customerType === 'COMPANY' && !quickNote && (
                    <div className="interaction-field">
                      <label htmlFor="interaction-contact">İrtibat kişisi</label>
                      <select
                        id="interaction-contact"
                        value={contact}
                        onChange={(event) => {
                          edited();
                          setContact(event.target.value);
                        }}
                      >
                        <option value="">İrtibat kişisi seçin</option>
                        {contact && !data.companyContacts.some((row) => row.id === contact) && (
                          <option value={contact} disabled>
                            Önceki irtibat artık aktif değil
                          </option>
                        )}
                        {data.companyContacts.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.displayName}
                            {row.isPrimary === true ? ' · Ana irtibat' : ''}
                            {row.role ? ' · ' + row.role : ''}
                          </option>
                        ))}
                      </select>
                      {!data.companyContacts.length && (
                        <p>Bu müşterinin aktif irtibat kişisi bulunmuyor.</p>
                      )}
                    </div>
                  )}
                  <div className="interaction-field">
                    <label htmlFor="interaction-note">
                      {outcome === 'NOTE' ? 'Not' : 'Not (isteğe bağlı)'}
                    </label>
                    <textarea
                      id="interaction-note"
                      maxLength={1000}
                      rows={3}
                      value={note}
                      onChange={(event) => {
                        setError('');
                        setNote(event.target.value);
                        if (pristine) {
                          setPristine(false);
                          onRiskChange('draft');
                        }
                      }}
                    />
                  </div>
                  <details
                    hidden={quickNote}
                    className="interaction-settings"
                    open={comparison || undefined}
                  >
                    <summary>
                      <span>
                        {outcome === 'NOTE'
                          ? `Kayıt zamanı · ${occurrenceLabel(occurred)} (değiştir)`
                          : `${interactionChannels[channel] || 'Kanal seçilmedi'} · ${occurrenceLabel(occurred)} (değiştir)`}
                      </span>
                      <ChevronDown aria-hidden="true" />
                    </summary>
                    <div className="interaction-settings-fields">
                      {outcome !== 'NOTE' && (
                        <div className="interaction-field">
                          <label htmlFor="interaction-channel">İletişim kanalı</label>
                          <select
                            id="interaction-channel"
                            value={channel}
                            onChange={(event) => {
                              edited();
                              setChannel(event.target.value as InteractionChannel | '');
                            }}
                          >
                            <option value="">Kanal seçin</option>
                            {Object.entries(interactionChannels).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="interaction-field">
                        <label htmlFor="interaction-occurred">Gerçekleşme zamanı (İstanbul)</label>
                        <Input
                          id="interaction-occurred"
                          type="datetime-local"
                          step="1"
                          value={occurred}
                          onChange={(event) => {
                            edited();
                            setOccurred(event.target.value);
                          }}
                        />
                      </div>
                    </div>
                  </details>
                  {comparison && (
                    <p role="status">
                      Bu kayıt az önce değişti. Güncel hâlini gösteriyoruz; kontrol edip yeniden
                      kaydedin.
                    </p>
                  )}
                  {(followupTask || planFollowup) && (
                    <div className="interaction-field interaction-followup-choice">
                      <FollowupTimeChoices
                        id="interaction-followup-due"
                        label="Sonraki arama"
                        none="Tarih değişmesin"
                        latest={followupLatest}
                        value={planFollowup ? followupDue : ''}
                        onChange={choosePlan}
                      />
                      <small>
                        {followupUnavailable
                          ? 'Bu takip değişti. Görüşmeyi kaydetmek için "Tarih değişmesin" seçin.'
                          : planFollowup
                            ? 'Kaydedince bu takip kapanır, seçtiğiniz zamanda yeni arama açılır.'
                            : 'Takip zamanı aynı kalır.'}
                      </small>
                    </div>
                  )}
                </fieldset>
                <div className="interaction-actions record-editor-actions">
                  <Button
                    type="submit"
                    form={inline ? formId : undefined}
                    disabled={locked || (inline && (disabled || !!submitBlockedReason))}
                  >
                    {quickNote ? 'Notu kaydet' : inline ? 'Kaydet' : 'İletişim kaydını kaydet'}
                  </Button>
                  {(!inline || !pristine) && (
                    <Button
                      variant="outline"
                      disabled={busy || !!pending || needsRead}
                      onClick={closeEditor}
                    >
                      {inline ? 'Temizle' : 'Vazgeç'}
                    </Button>
                  )}
                </div>
                {inline && submitBlockedReason && <p role="status">{submitBlockedReason}</p>}
                {inline && (onContinueToOffer || onOpenOutcome) && (
                  <div className="interaction-next-steps" aria-label="Diğer işlemler">
                    {onContinueToOffer && (
                      <Button variant="outline" onClick={onContinueToOffer}>
                        Teklif tutarı gir
                      </Button>
                    )}
                    {onOpenOutcome && (
                      <Button variant="outline" onClick={onOpenOutcome}>
                        Sonucu kaydet (poliçe / yenilenmedi)
                      </Button>
                    )}
                  </div>
                )}
              </form>
            </RecordEditorLayout>
          )}
          <div className="interaction-history" hidden={opened && !comparison && !inline}>
            <div className="interaction-section-heading">
              <h4>İletişim geçmişi</h4>
              {!needsRead && !mustRefresh && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="İletişim geçmişini yenile"
                  title="İletişim geçmişini yenile"
                  disabled={busy || !!pending}
                  onClick={() => void load('refresh')}
                >
                  <RefreshCw aria-hidden="true" /> Yenile
                </Button>
              )}
            </div>
            {history.length ? (
              <>
                <dl className="interaction-history-facts">
                  {data.lastContactAt && (
                    <div>
                      <dt>Son görüşme</dt>
                      <dd>{interactionTime(data.lastContactAt) ?? 'Tarih bilgisi bulunmuyor'}</dd>
                    </div>
                  )}
                  {data.lastAttemptAt && (
                    <div>
                      <dt>Son temas denemesi</dt>
                      <dd>{interactionTime(data.lastAttemptAt) ?? 'Tarih bilgisi bulunmuyor'}</dd>
                    </div>
                  )}
                </dl>
                <InteractionTimeline rows={history.slice(0, 2)} />
                {history.length > 2 && (
                  <details className="interaction-history-older">
                    <summary>
                      <ChevronDown aria-hidden="true" />
                      Önceki kayıtlar ({history.length - 2})
                    </summary>
                    <InteractionTimeline rows={history.slice(2)} />
                  </details>
                )}
              </>
            ) : (
              <p className="interaction-history-empty">Henüz iletişim kaydı bulunmuyor.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
