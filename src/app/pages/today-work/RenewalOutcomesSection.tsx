import { useOperationExit } from './useOperationExit';
import { NextRenewalChoice, noContactNote } from '../renewals/NextRenewalChoice';
import { SalesWriteError } from '../sales/sales-write';
import { RenewalConflict, FollowupChanges } from './RenewalConflict';
import { salesLossResultSchema } from '../../../shared/sales-loss';
import { renewalLossCycleSchema } from '../../../shared/renewal-loss-cycle';
import { validBirthDate } from '../../../shared/customer-profile';
import { shiftDeadlineDay } from '../renewals/renewal-deadline';
import { canonicalOccurrence } from './interaction-model';
import {
  estimateNextRenewalDate,
  prepareCloseCycle,
  readCloseCycle,
  suggestRenewalReminder,
} from './renewal-cycle-context';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ApiResponse, LossReasonDto, TodayTaskDto } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import type { TaskOperationRisk, TaskReadback } from './TaskOperationsSection';
import { WonPolicyOperation } from './WonPolicyOperation';

interface Props {
  task: TodayTaskDto;
  cycleEnabled?: boolean;
  quickLoss?: boolean;
  lossCycleFrom?: string;
  directAction?: 'renew' | 'lost' | 'manage';
  completedFollowup?: boolean;
  /** "Poliçeleştir" on an offer row: open the policy step with that chosen price. */
  issueRequest?: { revisionId: string; n: number };
  returnToList?: () => void;
  onDismissRenewal?: () => void;
  read: (signal: AbortSignal) => Promise<TaskReadback>;
  canOperate: () => boolean;
  onRisk: (risk: TaskOperationRisk) => void;
  onApplied: (message: string, policyId?: string) => void;
}
type Kind = 'LOST' | 'VOIDED';
type LossReasonOption = Pick<LossReasonDto, 'id' | 'code' | 'name' | 'status' | 'version'>;
const voidReasons = {
  TECHNICAL_ERROR: 'Teknik hata — yanlış veya hatalı oluşturulmuş yenileme kaydı.',
  DUPLICATE: 'Mükerrer kayıt — aynı yenileme işi zaten başka bir kayıtta izleniyor.',
  NOT_ELIGIBLE_AFTER_CANCELLATION_OR_RESTRUCTURE:
    'İptal veya yeniden yapılandırma sonrası bu kayıt üzerinden yenileme artık uygun değil.',
} as const;
interface Attempt {
  readonly kind: Kind;
  readonly url: string;
  readonly method: 'POST';
  readonly body: string;
  readonly key: string;
  readonly target: TodayTaskDto;
}
interface Result {
  renewalId: string;
  primaryTaskId: string;
  previousState: string;
  state: Kind;
  renewalVersion: number;
  taskVersion: number;
  closedAt: string;
  salesCycle?: unknown;
  lossReasonId?: string;
  voidReasonCode?: string;
}
interface Accepted {
  attempt: Attempt;
  result: Result | null;
}
function canonicalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return false;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) && d.toISOString() === value;
}
function validResult(value: unknown, a: Attempt): value is Result {
  if (!value || typeof value !== 'object') return false;
  const r = value as Result,
    b = JSON.parse(a.body);
  if (b.salesCycle) {
    const parsed = salesLossResultSchema.safeParse(r.salesCycle);
    if (!parsed.success) return false;
    const cycle = parsed.data,
      next = b.salesCycle.nextCycle;
    if (
      cycle.caseId !== b.salesCycle.caseId ||
      cycle.caseVersion !== b.salesCycle.expectedCaseVersion + 1 ||
      cycle.taskId !== r.primaryTaskId ||
      cycle.taskVersion !== r.taskVersion ||
      cycle.closedAt !== r.closedAt ||
      (next.mode === 'FOLLOW_UP'
        ? !cycle.followup ||
          cycle.followup.dueAt !== next.dueAt ||
          cycle.followup.cycleDate !== next.cycleDate ||
          cycle.followup.dateBasis !== next.dateBasis
        : cycle.followup !== null)
    )
      return false;
  }
  return (
    r.renewalId === a.target.renewalId &&
    r.primaryTaskId === a.target.taskId &&
    r.primaryTaskId === b.expectedPrimaryTaskId &&
    r.previousState === a.target.renewalState &&
    r.state === a.kind &&
    r.renewalVersion === a.target.renewalVersion + 1 &&
    r.taskVersion === a.target.taskVersion + 1 &&
    canonicalDate(r.closedAt) &&
    (a.kind === 'LOST'
      ? r.lossReasonId === b.lossReasonId && r.voidReasonCode === undefined
      : r.voidReasonCode === b.voidReasonCode && r.lossReasonId === undefined)
  );
}
const openState = (t: TodayTaskDto) => !['WON', 'LOST', 'VOIDED'].includes(t.renewalState);
const sameTarget = (a: TodayTaskDto, b: TodayTaskDto) =>
  a.taskId === b.taskId && a.renewalId === b.renewalId && a.customerId === b.customerId;
async function catalog(signal: AbortSignal) {
  const d = await readCustomerResource<{ lossReasons: LossReasonDto[] }>(
    '/api/catalogs/selectable',
    signal,
  );
  if (
    !Array.isArray(d.lossReasons) ||
    d.lossReasons.some(
      (r) =>
        !r.id ||
        !r.code ||
        typeof r.name !== 'string' ||
        r.status !== 'ACTIVE' ||
        !Number.isSafeInteger(r.version),
    )
  )
    throw new Error('INVALID_CATALOG');
  return d.lossReasons;
}
async function renewalReadback(a: Attempt, signal: AbortSignal) {
  // Real contract: raw last-renewal ID cursor, not queue cursor or fabricated task detail.
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const root = `/api/customers/${encodeURIComponent(a.target.customerId)}/renewals?limit=50`;
    const d: {
      items: { id: string; state: string; version: number }[];
      nextCursor: string | null;
    } = await readCustomerResource(
      root + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      signal,
    );
    if (!Array.isArray(d.items) || !(d.nextCursor === null || typeof d.nextCursor === 'string'))
      throw new Error('INVALID_READBACK');
    const matches = d.items.filter((r) => r.id === a.target.renewalId);
    if (matches.length > 1) throw new Error('INVALID_READBACK');
    if (matches.length === 1) return matches[0]!;
    if (!d.nextCursor) break;
    if (
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(d.nextCursor) ||
      seen.has(d.nextCursor) ||
      d.items.at(-1)?.id !== d.nextCursor
    )
      throw new Error('INVALID_CURSOR');
    seen.add(d.nextCursor);
    cursor = d.nextCursor;
  }
  throw new Error('READBACK_NOT_FOUND_WITHIN_BOUND');
}
function useOutcome(kind: Kind, props: Props, blocked: () => boolean) {
  const editorId = useId();
  const [modified, setModified] = useState(false);
  const [target, setTarget] = useState<TodayTaskDto | null>(null),
    [reason, setReason] = useState(''),
    [notes, setNotes] = useState(''),
    [reasons, setReasons] = useState<LossReasonOption[] | null>(null),
    [chosen, setChosen] = useState<LossReasonOption | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [loadingOptions, setLoadingOptions] = useState(false),
    [pending, setPending] = useState<Attempt | null>(null),
    [accepted, setAccepted] = useState<Accepted | null>(null),
    [needsCompare, setNeedsCompare] = useState(false),
    [comparison, setComparison] = useState<TodayTaskDto | null>(null),
    [masked, setMasked] = useState(false),
    [error, setError] = useState('');
  const [cycleContext, setCycleContext] = useState<Awaited<
    ReturnType<typeof readCloseCycle>
  > | null>(null);
  const [nextMode, setNextMode] = useState('FOLLOW_UP'),
    [nextDue, setNextDue] = useState(''),
    [cycleDate, setCycleDate] = useState(''),
    [estimatedCycleDate, setEstimatedCycleDate] = useState(''),
    [exception, setException] = useState(''),
    [cycleNotes, setCycleNotes] = useState('');
  const effectiveCycleDate = cycleDate || estimatedCycleDate;
  const cycleRequired = kind === 'LOST' && props.cycleEnabled;
  const cycleMatches =
    cycleContext &&
    target &&
    cycleContext.renewalId === target.renewalId &&
    cycleContext.taskId === target.taskId &&
    cycleContext.renewalVersion === target.renewalVersion &&
    cycleContext.taskVersion === target.taskVersion;
  const compact =
    props.quickLoss &&
    cycleRequired &&
    cycleMatches &&
    !!props.lossCycleFrom &&
    cycleContext?.salesCycle?.canCreateFollowup !== false &&
    chosen?.code === 'OTHER' &&
    reason === chosen.id;
  const admission = useRef<import('../sales/sales-write').SalesAttempt | null>(null);
  const lock = useRef(false),
    epoch = useRef(0),
    controllers = useRef(new Set<AbortController>()),
    heading = useRef<HTMLHeadingElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const alive = (e: number, c: AbortController) => e === epoch.current && !c.signal.aborted;
  useEffect(
    () => () => {
      epoch.current++;
      for (const c of controllers.current) c.abort();
    },
    [],
  );
  useEffect(() => {
    if (target) heading.current?.focus();
  }, [target]);
  async function lossOptions(renewalId: string, signal: AbortSignal) {
    const cycle = cycleRequired ? await readCloseCycle(renewalId, signal) : null;
    const rows = cycle ? cycle.lossReasons : await catalog(signal);
    return { rows, cycle };
  }
  async function refreshCatalog(suggestFor?: string) {
    if (lock.current || pending || accepted) return;
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    lock.current = true;
    setBusy(true);
    setLoadingOptions(true);
    setError('');
    setConfirmed(false);
    try {
      const { rows, cycle } = await lossOptions(props.task.renewalId, c.signal);
      if (!alive(e, c)) return;
      setCycleContext(cycle);
      const referenceDate = suggestFor ?? (!nextDue ? effectiveCycleDate : '');
      if (referenceDate && cycle)
        setNextDue(suggestRenewalReminder(referenceDate, cycle.renewalWindowDays));
      setReasons(rows);
      const neutral =
        props.quickLoss &&
        cycle &&
        cycle.salesCycle?.canCreateFollowup !== false &&
        rows.find((row) => row.code === 'OTHER');
      if (neutral && !chosen) {
        setChosen(neutral);
        setReason(neutral.id);
        setNotes('Neden belirtilmedi');
      }
      if (!rows.length) setError('Katalogda aktif kayıp nedeni bulunmuyor.');
      if (chosen && !rows.some((row) => row.id === chosen.id && row.version === chosen.version)) {
        setReason('');
        setChosen(null);
      }
    } catch (cause) {
      if (alive(e, c)) {
        setReasons(null);
        setError(
          cycleRequired
            ? cause instanceof CustomerReadError && cause.status === 403
              ? 'Bu yenilemeyi kapatma yetkiniz yok.'
              : cause instanceof CustomerReadError && [404, 409].includes(cause.status)
                ? 'Bu yenilemenin açık takip bilgisi değişti. Yenilemeler listesinden kaydı tekrar açın.'
                : 'Kapatma seçenekleri yüklenemedi. Bağlantıyı kontrol edip tekrar deneyin.'
            : 'Kayıp nedenleri okunamadı. Yazdıklarınız duruyor; sayfayı yenileyip yeniden deneyin.',
        );
      }
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) {
        setLoadingOptions(false);
        setBusy(false);
      }
    }
  }
  function open() {
    if (lock.current || pending || accepted || blocked() || !props.canOperate()) return;
    setCycleContext(null);
    setNextMode('FOLLOW_UP');
    const estimate =
      props.lossCycleFrom && kind === 'LOST' ? estimateNextRenewalDate(props.lossCycleFrom) : '';
    setEstimatedCycleDate(estimate);
    setNextDue('');
    setCycleDate('');
    setException('');
    setCycleNotes('');
    setModified(false);
    setTarget({ ...props.task });
    setReason('');
    setNotes('');
    setChosen(null);
    setConfirmed(false);
    setNeedsCompare(false);
    setComparison(null);
    setMasked(false);
    setError('');
    if (kind === 'LOST') void refreshCatalog(estimate);
  }
  const requested = useRef(false);
  useEffect(() => {
    if (props.directAction !== 'lost') requested.current = false;
    if (kind === 'LOST' && props.directAction === 'lost' && !requested.current) {
      requested.current = true;
      open();
    }
  });
  async function verify(saved: Accepted, e: number, c: AbortController) {
    try {
      const row = await renewalReadback(saved.attempt, c.signal);
      if (!alive(e, c)) return;
      const r = saved.result;
      if (!r || row.state !== r.state || row.version !== r.renewalVersion) {
        setError(
          `Kayıt kabul edildi ancak sonuç bilgileri eksik veya tutarsız. Başarı henüz doğrulanmadı. Yalnız sonucu kontrol edin; kayıt yeniden gönderilmeyecek.`,
        );
        return;
      }
      if (r.salesCycle) {
        const cycle = salesLossResultSchema.parse(r.salesCycle);
        const path = `/api/sales-cases/${encodeURIComponent(cycle.caseId)}/loss-operations/${encodeURIComponent(cycle.operationId)}`;
        const proof = salesLossResultSchema.parse(await readCustomerResource(path, c.signal));
        if (JSON.stringify(proof) !== JSON.stringify(cycle)) throw Error('INVALID_CYCLE_PROOF');
        if (!alive(e, c)) return;
      }
      setAccepted(null);
      setTarget(null);
      setConfirmed(false);
      setReason('');
      setNotes('');
      props.onApplied(
        `${kind === 'LOST' ? 'Yenilenmedi' : 'Geçersiz'} sonucu kaydedildi.${r.salesCycle && salesLossResultSchema.parse(r.salesCycle).followup ? ' Sonraki dönem takibi oluşturuldu.' : ''}`,
      );
    } catch (cause) {
      if (!alive(e, c)) return;
      if (cause instanceof CustomerReadError && [401, 403, 404].includes(cause.status))
        setMasked(true);
      setError(
        'Kayıt kabul edildi; yenilemenin güncel sonucu henüz okunamadı. Başarı henüz doğrulanmadı. Yalnız sonucu kontrol edin; kayıt tekrar gönderilmeyecek.',
      );
    }
  }
  async function recover() {
    if (!accepted || lock.current) return;
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    lock.current = true;
    setBusy(true);
    try {
      await verify(accepted, e, c);
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) setBusy(false);
    }
  }
  async function transmit(a: Attempt) {
    if (lock.current || accepted || blocked() || !props.canOperate()) return;
    lock.current = true;
    setBusy(true);
    setPending(a);
    setError('');
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    try {
      const csrf = await getCsrfToken();
      if (!alive(e, c)) return;
      const response = await fetch(a.url, {
        method: a.method,
        body: a.body,
        signal: c.signal,
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': a.key,
        },
      });
      if (!alive(e, c)) return;
      const body = (await response.json().catch(() => null)) as ApiResponse<unknown> | null;
      if (!alive(e, c)) return;
      if (!response.ok) {
        if (response.status >= 500 || [408, 429].includes(response.status))
          throw new Error('UNCERTAIN');
        if (response.status === 403) invalidateCsrfToken();
        if (
          body &&
          !body.success &&
          ['LOSS_REASON_NOT_ACTIVE', 'LOSS_REASON_VERSION_CONFLICT'].includes(body.error.code)
        ) {
          setPending(null);
          setReasons(null);
          setConfirmed(false);
          setError(
            'Seçilen neden değişti veya pasife alındı. Güncel seçenekleri yükleyip nedeni yeniden seçin.',
          );
          return;
        }
        if (body && !body.success && body.error.code === 'NEXT_CYCLE_ALREADY_COVERED') {
          setPending(null);
          setConfirmed(false);
          setError(
            'Bu risk için gelecek dönemi kapsayan bir poliçe var. Mükerrer takip açmadan kaydedebilirsiniz.',
          );
          return;
        }
        setPending(null);
        setConfirmed(false);
        setNeedsCompare(true);
        setComparison(null);
        if ([401, 403, 404].includes(response.status)) setMasked(true);
        setError(
          response.status === 409
            ? 'Siz işlem yaparken takip değişti. Taslağınız duruyor. Güncel takibi kontrol edin.'
            : parseAppError(response.status, body && !body.success ? body.error : undefined)
                .message,
        );
        return;
      }
      // Any accepted HTTP write is GET-only thereafter, even with malformed success evidence.
      const saved: Accepted = {
        attempt: a,
        result: body?.success && validResult(body.data, a) ? body.data : null,
      };
      setPending(null);
      setAccepted(saved);
      await verify(saved, e, c);
    } catch {
      if (alive(e, c))
        setError(
          'Kaydın ulaşıp ulaşmadığı belli değil. Bu ekrandan yeniden deneyin; ikinci kayıt oluşmaz.',
        );
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) setBusy(false);
    }
  }
  async function compare() {
    if (!target || lock.current || pending || accepted || blocked() || !props.canOperate()) return;
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    lock.current = true;
    setBusy(true);
    setConfirmed(false);
    setComparison(null);
    try {
      const [fresh, options] = await Promise.all([
        props.read(c.signal),
        kind === 'LOST' ? lossOptions(target.renewalId, c.signal) : null,
      ]);
      if (!alive(e, c)) return;
      setCycleContext(options?.cycle ?? null);
      const t = fresh.current;
      setReasons(options?.rows ?? null);
      setMasked(false);
      if (!t || !sameTarget(t, target) || !openState(t)) {
        setError('Bu takip artık sonuçlandırılamıyor. Yenilemenin güncel durumunu kontrol edin.');
        return;
      }
      setComparison(t);
      setError('Aynı takip hâlâ açık. Güncel bilgileri kontrol edip kararınızı yeniden onaylayın.');
    } catch {
      if (alive(e, c)) {
        setMasked(true);
        setError('Güncel bilgiler okunamadı. Yazdıklarınız duruyor; yeniden deneyin.');
      }
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) setBusy(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !target ||
      lock.current ||
      pending ||
      accepted ||
      needsCompare ||
      masked ||
      blocked() ||
      !props.canOperate() ||
      !openState(target)
    )
      return;
    if ((!confirmed && !compact) || !reason) {
      setError('Açık neden seçimi ve ayrı son onay gerekir.');
      return;
    }
    const trimmed = notes.trim();
    if (
      kind === 'LOST' &&
      (!chosen ||
        !reasons?.some(
          (r) => r.id === reason && r.code === chosen.code && r.version === chosen.version,
        ) ||
        (chosen.code === 'OTHER' && (!trimmed || trimmed.length > 500)))
    ) {
      setError('Aktif kayıp nedeni ve OTHER için 1–500 karakter açıklama gerekir.');
      return;
    }
    if (kind === 'VOIDED' && !Object.hasOwn(voidReasons, reason)) return;
    let salesCycle;
    if (cycleRequired) {
      let current = cycleContext?.salesCycle;
      const dueAt = canonicalOccurrence(
        compact ? suggestRenewalReminder(effectiveCycleDate, 15) : nextDue,
      );
      if (!cycleMatches || !cycleContext || (!current && !props.lossCycleFrom)) {
        setError('Güncel yenileme ve takip bilgilerini kontrol edin.');
        return;
      }
      if (
        nextMode === 'FOLLOW_UP' &&
        (current?.canCreateFollowup === false || !dueAt || Date.parse(dueAt) <= Date.now())
      ) {
        setError('Yeni takip için uygun yetki ve gelecekte bir tarih gerekir.');
        return;
      }
      if (nextMode === 'NO_FOLLOW_UP' && (!cycleNotes.trim() || !exception)) {
        setError('Takip açmama nedenini ve kısa açıklamayı girin.');
        return;
      }
      if (!current) {
        const epochAtStart = epoch.current;
        const controller = new AbortController();
        controllers.current.add(controller);
        lock.current = true;
        setBusy(true);
        try {
          const prepared = await prepareCloseCycle(
            target.customerId,
            cycleContext,
            target.dueAt,
            admission,
            controller.signal,
          );
          if (!alive(epochAtStart, controller)) return;
          setCycleContext(prepared);
          current = prepared.salesCycle;
          if (!current) throw new Error('Takip kaydı doğrulanamadı.');
          if (nextMode === 'FOLLOW_UP' && !current.canCreateFollowup) {
            setError('Yeni takip açmak için gereken yetki eksik. Takip planını kontrol edin.');
            return;
          }
        } catch (cause) {
          if (!alive(epochAtStart, controller)) return;
          if (cause instanceof SalesWriteError && cause.definitive && cause.status === 409) {
            setConfirmed(false);
            setNeedsCompare(true);
            setComparison(null);
            setError(
              'Siz işlem yaparken takip değişti. Taslağınız duruyor. Güncel takibi kontrol edin.',
            );
          } else {
            setError(cause instanceof Error ? cause.message : 'Takip kaydı doğrulanamadı.');
          }
          return;
        } finally {
          controllers.current.delete(controller);
          lock.current = false;
          if (epochAtStart === epoch.current) setBusy(false);
        }
      }
      const parsed = renewalLossCycleSchema.safeParse({
        caseId: current.caseId,
        expectedCaseVersion: current.expectedCaseVersion,
        notes: cycleNotes.trim() || null,
        nextCycle:
          nextMode === 'FOLLOW_UP'
            ? {
                mode: nextMode,
                cycleDate: effectiveCycleDate || null,
                dateBasis: cycleDate ? 'KNOWN_END_DATE' : 'MANUAL',
                dueAt,
              }
            : { mode: 'NO_FOLLOW_UP', exceptionCode: exception },
      });
      if (!parsed.success) {
        setError(
          'Takip bilgilerini kontrol edin. Takip açılmayacaksa neden ve kısa açıklama gerekir.',
        );
        return;
      }
      salesCycle = parsed.data;
    }
    // The renewal form validates the selected version in the closing batch.
    if (kind === 'LOST' && !cycleRequired) {
      const e = epoch.current,
        c = new AbortController();
      controllers.current.add(c);
      lock.current = true;
      setBusy(true);
      try {
        const rows = await catalog(c.signal);
        if (!alive(e, c)) return;
        setReasons(rows);
        if (
          !rows.some(
            (r) => r.id === reason && r.code === chosen!.code && r.version === chosen!.version,
          )
        ) {
          setConfirmed(false);
          setError(
            'Seçilen kayıp nedeni artık kullanılmıyor. Başka bir neden seçip yeniden kaydedin.',
          );
          return;
        }
      } catch {
        if (alive(e, c)) {
          setReasons(null);
          setError('Kayıp nedenleri okunamadı. Yazdıklarınız duruyor; kayıt yapılmadı.');
        }
        return;
      } finally {
        controllers.current.delete(c);
        lock.current = false;
        if (e === epoch.current) setBusy(false);
      }
      if (e !== epoch.current) return;
    }
    const snapshot = { ...target };
    void transmit({
      kind,
      target: snapshot,
      url: `/api/renewals/${encodeURIComponent(snapshot.renewalId)}/${kind === 'LOST' ? 'close-lost' : 'void'}`,
      method: 'POST',
      key: crypto.randomUUID(),
      body: JSON.stringify({
        expectedPrimaryTaskId: snapshot.taskId,
        expectedRenewalVersion: snapshot.renewalVersion,
        expectedTaskVersion: snapshot.taskVersion,
        ...(salesCycle ? { salesCycle } : {}),
        ...(kind === 'LOST' && cycleRequired && chosen
          ? { expectedLossReasonVersion: chosen.version }
          : {}),
        ...(kind === 'LOST'
          ? { lossReasonId: reason, lossReasonNotes: chosen!.code === 'OTHER' ? trimmed : null }
          : { voidReasonCode: reason }),
      }),
    });
  }
  const unresolved = busy || !!pending || !!accepted,
    directLoss = props.directAction === 'lost' && kind === 'LOST',
    risk = { dirty: !!target && (!directLoss || modified), unresolved };
  const exit = useOperationExit(directLoss ? 'loss' : undefined, modified, unresolved, close);
  function close() {
    if (unresolved) return;
    if (directLoss && props.returnToList) {
      props.returnToList();
      return;
    }
    setTarget(null);
    setReason('');
    setNotes('');
    setError('');
    setConfirmed(false);
    setComparison(null);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  function panel() {
    return (
      <>
        {!target && (
          <Button ref={trigger} variant="outline" disabled={unresolved || blocked()} onClick={open}>
            {kind === 'LOST' ? 'Yenilenmedi olarak sonuçlandır' : 'Geçersiz olarak işaretle'}
          </Button>
        )}
        {target && (
          <RecordEditorLayout
            id={editorId}
            title={kind === 'LOST' ? 'Yenilenmedi olarak kapat' : 'Hatalı yenileme kaydını düzelt'}
            titleRef={heading}
            compact={!!props.quickLoss && directLoss}
            back={directLoss && props.returnToList ? 'Yenilemelere dön' : 'Sonuca dön'}
            onBack={exit.requestExit}
            locked={unresolved}
            context={
              <p>
                {masked
                  ? 'Kayıt ayrıntıları gizlendi.'
                  : [target.customerDisplayName, target.policyNumber].filter(Boolean).join(' · ')}
              </p>
            }
          >
            {exit.prompt}
            <form
              onChangeCapture={() => setModified(true)}
              aria-label={`${kind} sonuçlandırma`}
              onSubmit={(e) => void submit(e)}
              className="today-outcome-form"
            >
              {!compact && (
                <p>
                  {kind === 'LOST'
                    ? 'Yenileme ve mevcut takip kapanır.'
                    : 'Hatalı yenileme ve mevcut takip kapanır. Müşteri geçerli bir teklifi reddettiyse Yenilenmedi sonucunu seçin.'}
                  {cycleRequired && ' Seçtiğiniz sonraki dönem planı da kaydedilir.'}
                </p>
              )}
              {busy && (
                <p role="status" className="renewal-outcome-progress">
                  {loadingOptions
                    ? 'Kapatma seçenekleri yükleniyor…'
                    : accepted
                      ? 'Kayıt doğrulanıyor…'
                      : needsCompare
                        ? 'Güncel takip okunuyor…'
                        : 'Kaydediliyor…'}
                </p>
              )}
              {compact && !masked && (
                <fieldset disabled={unresolved || needsCompare}>
                  <NextRenewalChoice
                    estimate={estimatedCycleDate}
                    date={cycleDate}
                    previous={props.lossCycleFrom}
                    onDate={setCycleDate}
                    stopped={nextMode === 'NO_FOLLOW_UP'}
                    onStop={(stop) => {
                      setNextMode(stop ? 'NO_FOLLOW_UP' : 'FOLLOW_UP');
                      setException(stop ? 'NO_FURTHER_CONTACT' : '');
                      setCycleNotes(stop ? noContactNote : '');
                    }}
                  />
                  <Button
                    type="submit"
                    variant={nextMode === 'NO_FOLLOW_UP' ? 'danger' : 'default'}
                  >
                    {nextMode === 'NO_FOLLOW_UP'
                      ? 'Takip açmadan kapat'
                      : 'Yenilenmedi olarak kaydet'}
                  </Button>
                </fieldset>
              )}
              {!compact && !masked && (!cycleRequired || !!reasons?.length) && (
                <>
                  <fieldset disabled={unresolved || needsCompare}>
                    <label>
                      {kind === 'LOST' ? 'Kayıp nedeni' : 'Geçersizlik nedeni'}
                      <select
                        value={reason}
                        onChange={(e) => {
                          setReason(e.target.value);
                          setChosen(reasons?.find((r) => r.id === e.target.value) ?? null);
                          setConfirmed(false);
                        }}
                      >
                        <option value="">Neden seçin</option>
                        {kind === 'LOST'
                          ? reasons?.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))
                          : Object.entries(voidReasons).map(([code, label]) => (
                              <option key={code} value={code}>
                                {label}
                              </option>
                            ))}
                        {kind === 'LOST' && reason && !reasons?.some((r) => r.id === reason) && (
                          <option value={reason} disabled>
                            Önceki seçim artık kullanılamıyor
                          </option>
                        )}
                      </select>
                    </label>
                    {kind === 'LOST' && chosen?.code === 'OTHER' && (
                      <>
                        <label>
                          Diğer kayıp açıklaması
                          <textarea
                            aria-describedby="lost-outcome-note-help"
                            value={notes}
                            maxLength={500}
                            onChange={(e) => {
                              setNotes(e.target.value);
                              setConfirmed(false);
                            }}
                          />
                        </label>
                        <p id="lost-outcome-note-help">
                          Başındaki ve sonundaki boşluklar hariç 1–500 karakter. Hassas bilgi
                          yazmayın.
                        </p>
                      </>
                    )}
                    {cycleRequired &&
                      (cycleMatches && (cycleContext?.salesCycle || props.lossCycleFrom) ? (
                        <fieldset onChange={() => setConfirmed(false)}>
                          <legend>Sonraki dönem</legend>
                          <label>
                            Takip planı
                            <select value={nextMode} onChange={(e) => setNextMode(e.target.value)}>
                              <option value="FOLLOW_UP">Sonraki dönem tekrar takip et</option>
                              <option value="NO_FOLLOW_UP">
                                Gerekçeli istisna: yeni takip açma
                              </option>
                            </select>
                          </label>
                          {nextMode === 'FOLLOW_UP' ? (
                            <>
                              {cycleContext?.salesCycle?.canCreateFollowup === false && (
                                <p>Bu bağlamda yeni takip oluşturma yetkiniz yok.</p>
                              )}
                              <label>
                                Bilinen sonraki poliçe bitişi (isteğe bağlı)
                                <input
                                  type="date"
                                  value={cycleDate}
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    setCycleDate(value);
                                    if (cycleContext)
                                      setNextDue(
                                        suggestRenewalReminder(
                                          value || estimatedCycleDate,
                                          cycleContext.renewalWindowDays,
                                        ),
                                      );
                                  }}
                                />
                              </label>
                              <label>
                                Takip zamanı · İstanbul
                                <input
                                  type="datetime-local"
                                  required
                                  max={
                                    validBirthDate(effectiveCycleDate)
                                      ? shiftDeadlineDay(effectiveCycleDate, -1) + 'T23:59'
                                      : undefined
                                  }
                                  value={nextDue}
                                  onChange={(e) => setNextDue(e.target.value)}
                                />
                              </label>
                              {!cycleDate && estimatedCycleDate && (
                                <p>
                                  Tahmini vade {estimatedCycleDate.split('-').reverse().join('.')}.
                                </p>
                              )}
                              {effectiveCycleDate && (
                                <p>
                                  Takip, vade gelmeden önce planlanır. Acente ayarı{' '}
                                  {cycleContext?.renewalWindowDays ?? 30} gün.
                                </p>
                              )}
                            </>
                          ) : (
                            <label>
                              Takip açmama nedeni
                              <select
                                required
                                value={exception}
                                onChange={(e) => setException(e.target.value)}
                              >
                                <option value="">Neden seçin</option>
                                <option value="NO_FURTHER_CONTACT">
                                  Müşteri tekrar iletişim istemiyor
                                </option>
                                <option value="DUPLICATE">Mükerrer çalışma</option>
                                <option value="TECHNICAL_ERROR">Yanlış açılmış çalışma</option>
                              </select>
                            </label>
                          )}
                          <label>
                            Takip açıklaması
                            <textarea
                              maxLength={500}
                              required={nextMode === 'NO_FOLLOW_UP'}
                              value={cycleNotes}
                              onChange={(e) => setCycleNotes(e.target.value)}
                            />
                          </label>
                        </fieldset>
                      ) : cycleMatches ? (
                        <p>
                          Vade bilgisi bulunamadı. Poliçe bitiş tarihini ve takip kaydını kontrol
                          edin.
                        </p>
                      ) : (
                        <p>Güncel takip bilgisi doğrulanana kadar kayıt yapılamaz.</p>
                      ))}
                    <p>
                      Seçili sonuç: {kind === 'LOST' ? 'Yenilenmedi' : 'Geçersiz'}; neden:{' '}
                      {kind === 'LOST'
                        ? (chosen?.name ?? 'Seçilmedi')
                        : (voidReasons[reason as keyof typeof voidReasons] ?? 'Seçilmedi')}
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      {kind === 'LOST' ? 'Yenilenmedi' : 'Geçersiz'} sonucunu ve seçili nedeni
                      onaylıyorum
                    </label>
                    <Button
                      type="submit"
                      variant={kind === 'VOIDED' ? 'danger' : 'default'}
                      disabled={
                        (kind === 'LOST' && !reasons) ||
                        (cycleRequired &&
                          (!cycleMatches || (!cycleContext?.salesCycle && !props.lossCycleFrom)))
                      }
                    >
                      {busy
                        ? accepted
                          ? 'Doğrulanıyor…'
                          : 'Kaydediliyor…'
                        : kind === 'LOST'
                          ? 'Yenilenmedi olarak kaydet'
                          : 'Geçersiz olarak kaydet'}
                    </Button>
                  </fieldset>
                </>
              )}
              {masked && <p>Bu kaydı görme izniniz doğrulanamadı; ayrıntılar gizlendi.</p>}
              {error && (!needsCompare || masked || comparison) && <p role="alert">{error}</p>}
              {kind === 'LOST' && !reasons?.length && !pending && !accepted && !busy && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void refreshCatalog()}
                >
                  {cycleRequired ? 'Seçenekleri tekrar yükle' : 'Kayıp nedenlerini yeniden oku'}
                </Button>
              )}
              {needsCompare && !pending && !accepted && !comparison && (
                <RenewalConflict target={target} message={error} masked={masked}>
                  <Button type="button" disabled={busy} onClick={() => void compare()}>
                    Güncel takibi kontrol et
                  </Button>
                </RenewalConflict>
              )}
              {comparison && !masked && (
                <div>
                  <FollowupChanges before={target} after={comparison} />
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setTarget({ ...comparison });
                      setComparison(null);
                      setNeedsCompare(false);
                      setConfirmed(false);
                      setError('Güncel takip açıldı. Nedeni kontrol edip yeniden kaydedin.');
                    }}
                  >
                    Güncel takiple devam et
                  </Button>
                </div>
              )}
              {pending && (
                <Button type="button" disabled={busy} onClick={() => void transmit(pending)}>
                  Aynı {kind} isteğini yeniden dene
                </Button>
              )}
              {accepted && (
                <Button type="button" disabled={busy} onClick={() => void recover()}>
                  Yalnız yenileme okumasını yeniden dene
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={unresolved}
                onClick={exit.requestExit}
              >
                Vazgeç
              </Button>
            </form>
          </RecordEditorLayout>
        )}
      </>
    );
  }
  return { risk, panel };
}
export function RenewalOutcomesSection(props: Props) {
  const lostRisk = useRef<TaskOperationRisk>({ dirty: false, unresolved: false }),
    voidRisk = useRef<TaskOperationRisk>({ dirty: false, unresolved: false }),
    wonRisk = useRef<TaskOperationRisk>({ dirty: false, unresolved: false });
  const [won, setWon] = useState<TaskOperationRisk>({ dirty: false, unresolved: false });
  const createRisk = useRef<TaskOperationRisk>({ dirty: false, unresolved: false });
  const [created, setCreated] = useState<TaskOperationRisk>({ dirty: false, unresolved: false });
  const lost = useOutcome(
      'LOST',
      props,
      () =>
        voidRisk.current.dirty ||
        voidRisk.current.unresolved ||
        wonRisk.current.dirty ||
        wonRisk.current.unresolved ||
        createRisk.current.dirty ||
        createRisk.current.unresolved,
    ),
    voided = useOutcome(
      'VOIDED',
      props,
      () =>
        lostRisk.current.dirty ||
        lostRisk.current.unresolved ||
        wonRisk.current.dirty ||
        wonRisk.current.unresolved ||
        createRisk.current.dirty ||
        createRisk.current.unresolved,
    );
  lostRisk.current = lost.risk;
  voidRisk.current = voided.risk;
  const dirty = lost.risk.dirty || voided.risk.dirty || won.dirty || created.dirty,
    unresolved =
      lost.risk.unresolved || voided.risk.unresolved || won.unresolved || created.unresolved;
  useEffect(() => {
    props.onRisk({ dirty, unresolved });
  }, [dirty, unresolved, props.onRisk]);
  return (
    <section aria-label="Yenileme sonuçlandırma" className="today-outcomes">
      {!props.directAction && <h3>Sonuç</h3>}
      <div className="today-outcome-choices">
        <div
          className="today-outcome-choice"
          hidden={props.directAction === 'lost' || props.directAction === 'manage'}
        >
          <WonPolicyOperation
            {...props}
            mode="CREATE_POLICY"
            useSourceDefaults
            autoStart={props.directAction === 'renew'}
            startWith={props.issueRequest}
            onDismiss={props.directAction === 'renew' ? props.onDismissRenewal : undefined}
            blocked={() =>
              lostRisk.current.dirty ||
              lostRisk.current.unresolved ||
              voidRisk.current.dirty ||
              voidRisk.current.unresolved ||
              wonRisk.current.dirty ||
              wonRisk.current.unresolved
            }
            onRisk={(risk) => {
              createRisk.current = risk;
              setCreated((previous) =>
                previous.dirty === risk.dirty && previous.unresolved === risk.unresolved
                  ? previous
                  : risk,
              );
            }}
          />
        </div>
        <div
          className="today-outcome-choice"
          hidden={props.quickLoss || props.directAction === 'renew' || props.completedFollowup}
        >
          <WonPolicyOperation
            {...props}
            blocked={() =>
              lostRisk.current.dirty ||
              lostRisk.current.unresolved ||
              voidRisk.current.dirty ||
              voidRisk.current.unresolved ||
              createRisk.current.dirty ||
              createRisk.current.unresolved
            }
            onRisk={(risk) => {
              wonRisk.current = risk;
              setWon((previous) =>
                previous.dirty === risk.dirty && previous.unresolved === risk.unresolved
                  ? previous
                  : risk,
              );
            }}
          />
        </div>
        <div
          className="today-outcome-choice"
          hidden={props.directAction === 'renew' || props.directAction === 'manage'}
        >
          {lost.panel()}
        </div>
        <details
          hidden={props.directAction === 'renew' || props.directAction === 'lost'}
          className="today-offer-documents today-outcome-correction"
        >
          <summary>Hatalı yenileme kaydını düzelt</summary>
          {voided.panel()}
        </details>
      </div>
    </section>
  );
}
