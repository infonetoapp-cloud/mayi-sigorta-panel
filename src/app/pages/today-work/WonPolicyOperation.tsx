import { useOperationExit } from './useOperationExit';
import { FollowupChanges, RenewalConflict } from './RenewalConflict';
import { exactQuoteUrl } from './quote-model';
import { vehicleLabel } from '../../../shared/vehicles';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  ApiResponse,
  PolicyDetailDto,
  PolicyListResponseData,
  TodayTaskDto,
} from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { completionMoney } from '../../components/RenewalPolicySelector';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import type { TaskOperationRisk, TaskReadback } from './TaskOperationsSection';
import type { QuoteRecord, QuoteVersion } from './quote-model';
import { WonCreatePolicyForm, type CreateReview } from './WonCreatePolicyForm';
import { premiumMinor } from '../policies/policy-form-model';
import type { AcceptedPriceSource, WonPriceOption } from '../../../shared/renewal-won-price';
import {
  priceDifferences,
  priceOptionKey,
  useWonPriceOptions,
  WonPriceChoices,
  WonPriceOptionStatus,
} from './won-price-options';
interface Props {
  mode?: 'LINK_POLICY' | 'CREATE_POLICY';
  autoStart?: boolean;
  useSourceDefaults?: boolean;
  startWith?: { revisionId: string; n: number };
  completedFollowup?: boolean;
  returnToList?: () => void;
  onDismiss?: () => void;
  task: TodayTaskDto;
  read: (signal: AbortSignal) => Promise<TaskReadback>;
  canOperate: () => boolean;
  blocked: () => boolean;
  onRisk: (risk: TaskOperationRisk) => void;
  onApplied: (message: string, policyId?: string) => void;
}
interface Quote extends QuoteRecord {
  accepted_policy_id: string | null;
  events: (QuoteRecord['events'][number] & { accepted_policy_id?: string | null })[];
}
interface SelectedQuote {
  quoteId: string;
  quoteCas: number;
  version: QuoteVersion;
}
interface Attempt {
  readonly target: TodayTaskDto;
  readonly completedFollowup?: boolean;
  readonly policy: PolicyDetailDto | null;
  readonly create?: CreateReview;
  readonly quote: SelectedQuote | null;
  readonly price?: WonPriceOption;
  readonly url: string;
  readonly method: 'POST';
  readonly body: string;
  readonly key: string;
}
interface WonResult {
  renewalId: string;
  primaryTaskId: string;
  previousCompletedTaskId?: string;
  previousState: string;
  state: string;
  renewalVersion: number;
  taskVersion: number;
  closedAt: string;
  createdPolicyId: string | null;
  acceptedQuoteVersionId: string | null;
  acceptedPolicyId: string | null;
  acceptedPriceEvidence?: AcceptedPriceSource & { policyId: string };
  newPolicyIds: string[];
  linkIds: string[];
  links: {
    id: string;
    newPolicyId: string;
    allocatedNewPremiumMinor: number;
    currency: string;
    differentPolicyholderReasonCode: string | null;
  }[];
}
const canonical = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const dateOnly = (v: unknown) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && canonical(v + 'T00:00:00.000Z');
const open = (t: TodayTaskDto) => !['WON', 'LOST', 'VOIDED'].includes(t.renewalState);
const sameTask = (a: TodayTaskDto, b: TodayTaskDto) =>
  a.taskId === b.taskId && a.renewalId === b.renewalId && a.customerId === b.customerId;
function validPolicy(p: PolicyDetailDto, id: string, customer: string, agency?: string) {
  return (
    p?.id === id &&
    p.customerId === customer &&
    p.customer?.id === customer &&
    !!p.agencyId &&
    (!agency || p.agencyId === agency) &&
    p.status === 'ACTIVE' &&
    p.archivedAt === null &&
    Number.isSafeInteger(p.version) &&
    p.version > 0 &&
    Number.isSafeInteger(p.grossPremiumMinor) &&
    p.grossPremiumMinor >= 0 &&
    /^[A-Z]{3}$/.test(p.currency) &&
    !!p.policyNumber &&
    !!p.insurerId &&
    p.insurer?.id === p.insurerId &&
    !!p.productId &&
    p.product?.id === p.productId &&
    dateOnly(p.startDate) &&
    dateOnly(p.endDate) &&
    p.endDate > p.startDate
  );
}
function samePolicy(a: PolicyDetailDto, b: PolicyDetailDto) {
  return [
    'id',
    'agencyId',
    'customerId',
    'version',
    'policyNumber',
    'insurerId',
    'productId',
    'startDate',
    'endDate',
    'grossPremiumMinor',
    'currency',
    'status',
    'archivedAt',
  ].every((k) => a[k as keyof PolicyDetailDto] === b[k as keyof PolicyDetailDto]);
}
function createdPolicyMatches(p: PolicyDetailDto, id: string, c: CreateReview) {
  return (
    p?.id === id &&
    (!c.sourceVehicle ||
      (p.vehicle?.vehicleId === c.sourceVehicle.vehicleId &&
        p.vehicle.vehicleVersion === c.sourceVehicle.vehicleVersion)) &&
    p.agencyId === c.agencyId &&
    p.customer?.id === c.policy.customerId &&
    p.archivedAt === null &&
    p.version === 1 &&
    p.insurer?.id === c.policy.insurerId &&
    p.product?.id === c.policy.productId &&
    Number.isSafeInteger(p.grossPremiumMinor) &&
    BigInt(p.grossPremiumMinor) === premiumMinor(c.policy.grossPremium) &&
    Object.entries(c.policy).every(
      ([k, v]) => k === 'grossPremium' || k === 'finance' || p[k as keyof PolicyDetailDto] === v,
    )
  );
}
function eligible(q: Quote): SelectedQuote | null {
  if (
    !q?.id ||
    q.status !== 'SENT' ||
    !Number.isSafeInteger(q.version) ||
    !Array.isArray(q.versions) ||
    !Array.isArray(q.events)
  )
    return null;
  const vs = q.versions.filter((v) => v.id === q.current_version_id);
  if (vs.length !== 1) return null;
  const v = vs[0]!;
  if (
    !canonical(v.valid_until) ||
    Date.parse(v.valid_until) <= Date.now() ||
    !v.product_id ||
    !Number.isSafeInteger(v.gross_premium_minor) ||
    v.gross_premium_minor < 0 ||
    !/^[A-Z]{3}$/.test(v.currency) ||
    !q.events.some((e) => e.event === 'SENT' && e.quote_version_id === v.id)
  )
    return null;
  return { quoteId: q.id, quoteCas: q.version, version: structuredClone(v) };
}
const differences = (p: PolicyDetailDto, q: SelectedQuote) =>
  [
    p.productId !== q.version.product_id ? 'Ürün farklı' : null,
    p.grossPremiumMinor !== q.version.gross_premium_minor ? 'Brüt prim farklı' : null,
    p.currency !== q.version.currency ? 'Para birimi farklı' : null,
    p.startDate !== q.version.start_date || p.endDate !== q.version.end_date
      ? 'Poliçe dönemi farklı'
      : null,
  ].filter(Boolean);
function proof(value: unknown, a: Attempt): value is WonResult {
  if (!value || typeof value !== 'object') return false;
  const r = value as WonResult,
    p = a.create
      ? {
          id: r.createdPolicyId,
          grossPremiumMinor: Number(premiumMinor(a.create.policy.grossPremium)),
          currency: a.create.policy.currency,
        }
      : a.policy,
    t = a.target;
  if (
    !p ||
    (a.create &&
      (typeof r.createdPolicyId !== 'string' ||
        !/^[A-Za-z0-9_.:-]{1,128}$/.test(r.createdPolicyId) ||
        r.createdPolicyId === t.policyId))
  )
    return false;
  const evidence = r.acceptedPriceEvidence;
  const source = a.price?.source;
  return (
    r.renewalId === t.renewalId &&
    (a.completedFollowup
      ? r.previousCompletedTaskId === t.taskId &&
        typeof r.primaryTaskId === 'string' &&
        r.primaryTaskId.length > 0 &&
        r.primaryTaskId !== t.taskId
      : r.primaryTaskId === t.taskId) &&
    r.previousState === t.renewalState &&
    r.state === 'WON' &&
    r.renewalVersion === t.renewalVersion + 1 &&
    r.taskVersion === (a.completedFollowup ? 1 : t.taskVersion + 1) &&
    canonical(r.closedAt) &&
    (a.create ? r.createdPolicyId === p.id : r.createdPolicyId === null) &&
    r.acceptedQuoteVersionId === (a.quote?.version.id ?? null) &&
    r.acceptedPolicyId === (a.quote ? p.id : null) &&
    (source
      ? evidence?.policyId === p.id &&
        evidence?.kind === source.kind &&
        evidence.caseId === source.caseId &&
        evidence.expectedCaseVersion === source.expectedCaseVersion &&
        evidence.revisionId === source.revisionId &&
        evidence.acceptanceEventId === source.acceptanceEventId
      : evidence === undefined) &&
    Array.isArray(r.newPolicyIds) &&
    r.newPolicyIds.length === 1 &&
    r.newPolicyIds[0] === p.id &&
    Array.isArray(r.linkIds) &&
    r.linkIds.length === 1 &&
    typeof r.linkIds[0] === 'string' &&
    !!r.linkIds[0] &&
    Array.isArray(r.links) &&
    r.links.length === 1 &&
    r.links[0]?.id === r.linkIds[0] &&
    r.links[0].newPolicyId === p.id &&
    r.links[0].allocatedNewPremiumMinor === p.grossPremiumMinor &&
    r.links[0].currency === p.currency &&
    r.links[0].differentPolicyholderReasonCode === null
  );
}
async function history(
  t: TodayTaskDto,
  signal: AbortSignal,
  selection?: { quoteId: string; versionId: string; operationId?: string },
  cursor?: string | null,
) {
  const root = `/api/renewals/${encodeURIComponent(t.renewalId)}/quotes`;
  const d = await readCustomerResource<{ quotes: Quote[]; nextCursor?: string | null }>(
    selection
      ? exactQuoteUrl(root, selection.quoteId, selection.versionId, selection.operationId)
      : cursor
        ? `${root}?cursor=${encodeURIComponent(cursor)}`
        : root,
    signal,
  );
  if (!Array.isArray(d.quotes) || new Set(d.quotes.map((q) => q.id)).size !== d.quotes.length)
    throw Error('INVALID_QUOTES');
  return d;
}
async function renewal(a: Attempt, signal: AbortSignal) {
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const d: {
      items: { id: string; state: string; version: number }[];
      nextCursor: string | null;
    } = await readCustomerResource(
      `/api/customers/${encodeURIComponent(a.target.customerId)}/renewals?limit=50${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
      signal,
    );
    if (!Array.isArray(d.items) || !(d.nextCursor === null || typeof d.nextCursor === 'string'))
      throw Error('INVALID_READBACK');
    const hits = d.items.filter((r) => r.id === a.target.renewalId);
    if (hits.length > 1) throw Error('DUPLICATE');
    if (hits.length === 1) return hits[0]!;
    if (!d.nextCursor) break;
    if (
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(d.nextCursor) ||
      seen.has(d.nextCursor) ||
      d.items.at(-1)?.id !== d.nextCursor
    )
      throw Error('INVALID_CURSOR');
    seen.add(d.nextCursor);
    cursor = d.nextCursor;
  }
  throw Error('BOUND');
}
export function WonPolicyOperation(props: Props) {
  const creating = props.mode === 'CREATE_POLICY';
  const editorId = useId();
  const [formBusy, setFormBusy] = useState(false),
    [lastCreate, setLastCreate] = useState<CreateReview | null>(null),
    [createComparison, setCreateComparison] = useState<TodayTaskDto | null>(null);
  const [target, setTarget] = useState<TodayTaskDto | null>(null),
    [original, setOriginal] = useState<PolicyDetailDto | null>(null),
    [policy, setPolicy] = useState<PolicyDetailDto | null>(null),
    [items, setItems] = useState<PolicyListResponseData['items']>([]),
    [search, setSearch] = useState(''),
    [appliedSearch, setAppliedSearch] = useState(''),
    [cursor, setCursor] = useState<string | null>(null),
    [failedList, setFailedList] = useState<{ cursor: string | null; search: string } | null>(null),
    [quoteCursor, setQuoteCursor] = useState<string | null>(null),
    [quoteNext, setQuoteNext] = useState<string | null>(null),
    [quotes, setQuotes] = useState<Quote[] | null>(null),
    [quote, setQuote] = useState<SelectedQuote | null>(null),
    [price, setPrice] = useState<WonPriceOption | null>(null),
    [rejectedPrice, setRejectedPrice] = useState(0),
    [requiresSourceChoice, setRequiresSourceChoice] = useState(false),
    [reason, setReason] = useState(''),
    [allocation, setAllocation] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState<Attempt | null>(null),
    [accepted, setAccepted] = useState<{ attempt: Attempt; result: WonResult | null } | null>(null),
    [conflict, setConflict] = useState(false),
    [comparison, setComparison] = useState<{ task: TodayTaskDto; policy: PolicyDetailDto } | null>(
      null,
    ),
    [masked, setMasked] = useState(false),
    [error, setError] = useState('');
  const prices = useWonPriceOptions(!creating && !masked ? target?.renewalId : undefined);
  const matchingPrices = prices.options.filter(
    (option) => option.insurerId === policy?.insurerId && option.branchId === policy.branchId,
  );
  const lock = useRef(false),
    epoch = useRef(0),
    controllers = useRef(new Set<AbortController>()),
    heading = useRef<HTMLHeadingElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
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
  const [modified, setModified] = useState(false);
  const directCreate = creating && props.autoStart && !props.startWith;
  const unresolved = busy || formBusy || !!pending || !!accepted;
  useEffect(
    () => props.onRisk({ dirty: !!target && (!directCreate || modified), unresolved }),
    [target, unresolved, props.onRisk, directCreate, modified],
  );
  const alive = (e: number, c: AbortController) => e === epoch.current && !c.signal.aborted;
  async function job(work: (e: number, c: AbortController) => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    try {
      await work(e, c);
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) setBusy(false);
    }
  }
  function fail(cause: unknown) {
    if (cause instanceof CustomerReadError && [401, 403, 404].includes(cause.status))
      setMasked(true);
    setError(
      'Güncel bilgiler okunamadı. Yazdıklarınız duruyor; seçimleri kontrol edip yeniden deneyin.',
    );
  }
  async function list(
    t: TodayTaskDto,
    c: AbortController,
    e: number,
    s: string,
    next: string | null,
  ) {
    const query = new URLSearchParams({
      customerId: t.customerId,
      status: 'ACTIVE',
      pageSize: '25',
      includeLabels: 'true',
      sort: 'end_date_desc',
    });
    if (s) {
      query.set('search', s);
      query.set('searchMode', 'any');
    }
    if (next) query.set('cursor', next);
    try {
      const d = await readCustomerResource<PolicyListResponseData>(
        `/api/policies?${query}`,
        c.signal,
      );
      if (!alive(e, c)) return;
      if (
        !Array.isArray(d.items) ||
        !(d.nextCursor === null || typeof d.nextCursor === 'string') ||
        d.items.some((p) => p.customerId !== t.customerId)
      )
        throw Error('INVALID_LIST');
      setItems((prev) =>
        next ? [...prev, ...d.items.filter((p) => !prev.some((v) => v.id === p.id))] : d.items,
      );
      setCursor(d.nextCursor);
      setFailedList(null);
    } catch (cause) {
      if (alive(e, c)) {
        setFailedList({ cursor: next, search: s });
        if (!next) {
          setItems([]);
          setCursor(null);
        }
        fail(cause);
      }
    }
  }
  async function start() {
    if (target || lock.current || props.blocked() || !props.canOperate() || !open(props.task))
      return;
    const t = { ...props.task };
    setModified(false);
    setTarget(t);
    setError('');
    if (creating) return;
    prices.reload();
    await job(async (e, c) => {
      try {
        const p = await readCustomerResource<PolicyDetailDto>(
          `/api/policies/${encodeURIComponent(t.policyId ?? '')}`,
          c.signal,
        );
        if (!alive(e, c)) return;
        if (!validPolicy(p, t.policyId ?? '', t.customerId)) throw Error('INVALID_ORIGINAL');
        setOriginal(p);
        await list(t, c, e, '', null);
      } catch (cause) {
        if (alive(e, c)) fail(cause);
      }
    });
  }
  const startedWith = useRef(0);
  useEffect(() => {
    const request = props.startWith;
    if (props.autoStart || !request || startedWith.current === request.n || !creating) return;
    if (props.blocked() || !props.canOperate()) return;
    startedWith.current = request.n;
    void start();
  });
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!props.autoStart) autoStarted.current = false;
    if (props.autoStart && !autoStarted.current && !props.blocked() && props.canOperate()) {
      autoStarted.current = true;
      void start();
    }
  });
  async function select(id: string) {
    if (!target || !original || lock.current || pending || accepted || conflict) return;
    setPolicy(null);
    setQuote(null);
    setPrice(null);
    setReason('');
    setAllocation(false);
    setConfirmed(false);
    setError('');
    if (!id) return;
    await job(async (e, c) => {
      try {
        const p = await readCustomerResource<PolicyDetailDto>(
          `/api/policies/${encodeURIComponent(id)}`,
          c.signal,
        );
        if (!alive(e, c)) return;
        if (id === target.policyId || !validPolicy(p, id, target.customerId, original.agencyId))
          throw Error('INVALID_POLICY');
        if (
          original.vehicle &&
          (p.vehicle?.vehicleId !== original.vehicle.vehicleId || p.branchId !== original.branchId)
        ) {
          setError(
            'Bu poliçenin aracı veya branşı eşleşmiyor. ' +
              vehicleLabel(original.vehicle.details) +
              ' için aynı branştaki yeni poliçeyi seçin.',
          );
          return;
        }
        setPolicy(structuredClone(p));
      } catch (cause) {
        if (alive(e, c)) {
          fail(cause);
          setError(
            'Seçilen poliçe uygun veya yetkili değil. Aynı müşterinin yürürlükteki yeni dönem poliçesini ayrıca seçin.',
          );
        }
      }
    });
  }
  async function loadQuotes(pageCursor: string | null = null) {
    if (!target || lock.current || pending || accepted || conflict) return;
    setConfirmed(false);
    setQuote(null);
    setReason('');
    setQuotes(null);
    await job(async (e, c) => {
      try {
        const rows = await history(target, c.signal, undefined, pageCursor);
        if (alive(e, c)) {
          setQuotes(rows.quotes);
          setQuoteCursor(pageCursor);
          setQuoteNext(rows.nextCursor ?? null);
          setError('');
        }
      } catch (cause) {
        if (alive(e, c)) fail(cause);
      }
    });
  }
  async function verify(
    saved: { attempt: Attempt; result: WonResult | null },
    e: number,
    c: AbortController,
  ) {
    try {
      const a = saved.attempt,
        r = saved.result,
        row = await renewal(a, c.signal);
      const policyId = a.create ? r?.createdPolicyId : a.policy?.id;
      if (!policyId) throw Error('UNVERIFIED');
      const p = await readCustomerResource<PolicyDetailDto>(
        `/api/policies/${encodeURIComponent(policyId)}`,
        c.signal,
      );
      let quoteVerified = true;
      if (a.quote) {
        const rows = (
            await history(a.target, c.signal, {
              quoteId: a.quote.quoteId,
              versionId: a.quote.version.id,
            })
          ).quotes,
          q = rows.find((q) => q.id === a.quote!.quoteId);
        quoteVerified =
          !!q &&
          q.status === 'ACCEPTED' &&
          q.accepted_version_id === a.quote.version.id &&
          q.accepted_policy_id === policyId &&
          q.versions.some(
            (v) =>
              v.id === a.quote!.version.id &&
              JSON.stringify(v) === JSON.stringify(a.quote!.version),
          ) &&
          q.events.some(
            (ev) =>
              ev.event === 'ACCEPTED' &&
              ev.quote_version_id === a.quote!.version.id &&
              ev.accepted_policy_id === policyId &&
              canonical(ev.occurred_at) &&
              ev.occurred_at === r?.closedAt,
          );
      }
      if (!alive(e, c)) return;
      if (
        !r ||
        row.state !== 'WON' ||
        row.version !== r.renewalVersion ||
        !(a.create
          ? createdPolicyMatches(p, policyId, a.create)
          : !!a.policy &&
            validPolicy(p, a.policy.id, a.target.customerId, a.policy.agencyId) &&
            samePolicy(p, a.policy)) ||
        !quoteVerified
      )
        throw Error('UNVERIFIED');
      setAccepted(null);
      setTarget(null);
      setPolicy(null);
      setQuote(null);
      setPrice(null);
      setRejectedPrice(0);
      setRequiresSourceChoice(false);
      setOriginal(null);
      setConfirmed(false);
      props.onApplied(
        (a.create ? 'Yeni poliçe kaydedildi.' : 'Mevcut poliçe yenilemeye bağlandı.') +
          ' Takip tamamlandı.' +
          (a.price || a.quote ? ' Seçili teklif poliçeye bağlandı.' : ''),
        policyId,
      );
    } catch (cause) {
      if (alive(e, c)) {
        if (cause instanceof CustomerReadError && [401, 403, 404].includes(cause.status))
          setMasked(true);
        setError(
          'Kayıt kabul edildi; poliçe veya yenilemenin sonucu henüz doğrulanamadı. Başarı henüz doğrulanmadı. Yalnız sonucu kontrol edin; ikinci kayıt gönderilmeyecek.',
        );
      }
    }
  }
  async function transmit(a: Attempt) {
    if (lock.current || accepted || props.blocked() || !props.canOperate()) return;
    setPending(a);
    setError('');
    await job(async (e, c) => {
      try {
        const csrf = await getCsrfToken();
        if (!alive(e, c)) return;
        const r = await fetch(a.url, {
          method: a.method,
          body: a.body,
          signal: c.signal,
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': a.key,
          },
        });
        const d = (await r.json().catch(() => null)) as
          (ApiResponse<unknown> & { replayed?: boolean }) | null;
        if (!alive(e, c)) return;
        if (!r.ok) {
          if (r.status >= 500 || [408, 429].includes(r.status)) throw Error('UNCERTAIN');
          if (r.status === 403) invalidateCsrfToken();
          setPending(null);
          setConfirmed(false);
          setAllocation(false);
          const code = d && !d.success ? d.error.code : null;
          if (
            a.price &&
            ['PRICE_ACCEPTANCE_INVALID', 'PRICE_POLICY_MISMATCH'].includes(code ?? '')
          ) {
            setPrice(null);
            setReason('');
            setRejectedPrice((previous) => previous + 1);
            if (!creating) {
              setRequiresSourceChoice(true);
              prices.reload();
            }
            setError(
              code === 'PRICE_POLICY_MISMATCH'
                ? 'Kabul edilen fiyat bu poliçenin müşteri, şirket veya branşıyla eşleşmiyor. Seçimi kontrol edin.'
                : 'Fiyat değişmiş veya müşteri kabulü geri alınmış olabilir. Güncel fiyatı açıkça yeniden seçin. Poliçe bilgileriniz korundu.',
            );
            return;
          }
          setConflict(true);
          setComparison(null);
          if ([401, 403, 404].includes(r.status)) setMasked(true);
          if (r.status === 401) {
            parseAppError(401);
            return;
          }
          setError(
            code === 'RENEWAL_VEHICLE_CHANGED' || code === 'RENEWAL_VEHICLE_MISMATCH'
              ? 'Araç bilgileri eşleşmedi veya değişti. Yenileme açık kaldı. Müşteri kartındaki araç ve poliçe bağlantısını kontrol edin.'
              : r.status === 409
                ? creating
                  ? 'Poliçe numarası önceden kaydedilmiş veya takip değişmiş olabilir. Taslağınız duruyor. Güncel kayıtları kontrol edip yeniden inceleyin.'
                  : 'Poliçe bağlanamadı. Takip değişmiş, poliçe bağlanmış veya teklifin süresi dolmuş olabilir. Seçimleriniz duruyor.'
                : 'Bu işlem için yetkiniz veya seçtiğiniz kayıt doğrulanamadı.',
          );
          return;
        }
        const saved = {
          attempt: a,
          result:
            d?.success &&
            (!a.create || r.status === 201 || (r.status === 200 && d.replayed === true)) &&
            proof(d.data, a)
              ? d.data
              : null,
        };
        setPending(null);
        setAccepted(saved);
        await verify(saved, e, c);
      } catch {
        if (alive(e, c))
          setError(
            'Poliçe kaydının ulaşıp ulaşmadığı belli değil. Bu ekrandan yeniden deneyin; ikinci kayıt oluşmaz.',
          );
      }
    });
  }
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const submissionEpoch = epoch.current;
    if (
      !target ||
      !policy ||
      !original ||
      lock.current ||
      pending ||
      accepted ||
      conflict ||
      requiresSourceChoice ||
      masked ||
      props.blocked() ||
      !props.canOperate()
    )
      return;
    if (!allocation || !confirmed) {
      setError('Primin tamamını bu poliçeye bağladığınızı onaylayın.');
      return;
    }
    if (
      !validPolicy(policy, policy.id, target.customerId, original.agencyId) ||
      policy.id === target.policyId
    )
      return;
    const diff = policyDifferences(policy);
    if (
      quote &&
      (!canonical(quote.version.valid_until) || Date.parse(quote.version.valid_until) <= Date.now())
    ) {
      setConfirmed(false);
      setError('Seçili teklifin süresi doldu. Listeden güncel bir teklif seçin.');
      return;
    }
    if (diff.length && !/^[A-Z][A-Z0-9_]{2,63}$/.test(reason)) {
      setError('Teklif ile poliçe arasındaki farkın nedenini seçin.');
      return;
    }
    if (quote) {
      let ok = false;
      await job(async (e, c) => {
        try {
          const rows = (
              await history(target, c.signal, {
                quoteId: quote.quoteId,
                versionId: quote.version.id,
              })
            ).quotes,
            fresh = rows.find((q) => q.id === quote.quoteId),
            chosen = fresh ? eligible(fresh) : null;
          if (!alive(e, c)) return;
          ok =
            !!chosen &&
            chosen.quoteCas === quote.quoteCas &&
            JSON.stringify(chosen.version) === JSON.stringify(quote.version);
          if (!ok) {
            setConfirmed(false);
            setError(
              'Seçtiğiniz teklif değişti veya geçerliliğini yitirdi. Teklifleri yenileyip tekrar seçin.',
            );
          }
        } catch (cause) {
          if (alive(e, c)) fail(cause);
        }
      });
      if (!ok || submissionEpoch !== epoch.current) return;
    }
    void transmit({
      target: structuredClone(target),
      policy: structuredClone(policy),
      quote: quote ? structuredClone(quote) : null,
      ...(price ? { price: structuredClone(price) } : {}),
      url: `/api/renewals/${encodeURIComponent(target.renewalId)}/close-won`,
      method: 'POST',
      key: crypto.randomUUID(),
      body: JSON.stringify({
        expectedPrimaryTaskId: target.taskId,
        expectedRenewalVersion: target.renewalVersion,
        expectedTaskVersion: target.taskVersion,
        result: {
          kind: 'LINK_POLICY',
          newPolicyId: policy.id,
          expectedPolicyVersion: policy.version,
          allocatedNewPremiumMinor: policy.grossPremiumMinor,
          currency: policy.currency,
        },
        ...(quote ? { acceptedQuoteVersionId: quote.version.id } : {}),
        ...(price ? { acceptedPriceSource: price.source } : {}),
        ...(diff.length ? { quoteDifferenceReasonCode: reason } : {}),
      }),
    });
  }
  async function compare() {
    if (
      !target ||
      !policy ||
      lock.current ||
      pending ||
      accepted ||
      props.blocked() ||
      !props.canOperate()
    )
      return;
    setConfirmed(false);
    setAllocation(false);
    setComparison(null);
    await job(async (e, c) => {
      try {
        const fresh = await props.read(c.signal),
          p = await readCustomerResource<PolicyDetailDto>(
            `/api/policies/${encodeURIComponent(policy.id)}`,
            c.signal,
          );
        if (!alive(e, c)) return;
        if (
          !fresh.current ||
          !sameTask(target, fresh.current) ||
          !open(fresh.current) ||
          !validPolicy(p, policy.id, target.customerId, original?.agencyId)
        ) {
          setError('Bu takip veya poliçe artık bağlanamıyor. Taslağı kapatıp güncel kaydı seçin.');
          return;
        }
        setMasked(false);
        setComparison({ task: { ...fresh.current }, policy: p });
        setError(
          'Bu takip az önce değişti. Güncel hâlini açıp poliçeyi ve varsa teklifi yeniden seçin.',
        );
      } catch (cause) {
        if (alive(e, c)) fail(cause);
      }
    });
  }
  function reset() {
    if (directCreate && props.returnToList && !unresolved) {
      props.returnToList();
      return;
    }
    if (unresolved) return;
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    epoch.current++;
    setTarget(null);
    setOriginal(null);
    setPolicy(null);
    setQuote(null);
    setPrice(null);
    setRejectedPrice(0);
    setRequiresSourceChoice(false);
    setQuotes(null);
    setItems([]);
    setSearch('');
    setAppliedSearch('');
    setCursor(null);
    setFailedList(null);
    setReason('');
    setConfirmed(false);
    setAllocation(false);
    setConflict(false);
    setComparison(null);
    setMasked(false);
    setError('');
    setLastCreate(null);
    setCreateComparison(null);
    setFormBusy(false);
    props.onDismiss?.();
  }
  function policyDifferences(selected: PolicyDetailDto) {
    if (price)
      return priceDifferences(price, {
        premium: BigInt(selected.grossPremiumMinor),
        currency: selected.currency,
        startDate: selected.startDate,
        endDate: selected.endDate,
      });
    return quote ? differences(selected, quote) : [];
  }
  const diff = policy ? policyDifferences(policy) : [];
  async function compareCreate() {
    if (
      !target ||
      !lastCreate ||
      lock.current ||
      pending ||
      accepted ||
      props.blocked() ||
      !props.canOperate()
    )
      return;
    setCreateComparison(null);
    await job(async (e, c) => {
      try {
        const fresh = await props.read(c.signal);
        const query = new URLSearchParams({
          customerId: target.customerId,
          search: lastCreate.policy.policyNumber,
          searchMode: 'exact',
          pageSize: '25',
          status: 'ACTIVE',
        });
        const listed = await readCustomerResource<PolicyListResponseData>(
          '/api/policies?' + query,
          c.signal,
        );
        if (!alive(e, c)) return;
        if (
          !fresh.current ||
          !sameTask(target, fresh.current) ||
          !open(fresh.current) ||
          !Array.isArray(listed.items) ||
          listed.items.some((p) => p.customerId !== target.customerId)
        ) {
          setError(
            'Bu takip artık poliçelendirilemiyor. Yenilemenin güncel durumunu kontrol edin.',
          );
          return;
        }
        setMasked(false);
        setCreateComparison(fresh.current);
        setError(
          listed.items.length
            ? 'Bu müşteri için aynı numarayla kayıtlı poliçe var. Yeni kayıt açmadan önce müşteri kartını kontrol edin.'
            : 'Bu müşterinin aktif poliçelerinde aynı numara bulunamadı. Numarayı ve takip bilgilerini kontrol edin.',
        );
      } catch (cause) {
        if (alive(e, c)) fail(cause);
      }
    });
  }
  const exit = useOperationExit(
    props.startWith ? 'offer' : directCreate ? 'policy' : undefined,
    modified,
    unresolved,
    reset,
  );
  if (creating)
    return (
      <>
        {!target && (
          <Button
            ref={trigger}
            variant="default"
            disabled={!!target || unresolved || props.blocked()}
            onClick={() => void start()}
          >
            Poliçelendir
          </Button>
        )}
        {target && (
          <RecordEditorLayout
            id={editorId}
            title="Yenilemeden yeni poliçe oluştur"
            titleRef={heading}
            back={
              directCreate && props.returnToList
                ? 'Yenilemelere dön'
                : props.onDismiss
                  ? props.startWith
                    ? 'Tekliflere dön'
                    : 'Yenileme detayına dön'
                  : 'Sonuca dön'
            }
            onBack={exit.requestExit}
            locked={unresolved}
            context={
              <p>
                {masked
                  ? 'Kayıt ayrıntıları gizlendi.'
                  : `${target.customerDisplayName} · Yenilenen poliçe ${target.policyNumber ?? ''}`}
              </p>
            }
          >
            <section aria-label="WON yeni poliçe oluşturma" className="today-outcome-form">
              {exit.prompt}
              <WonCreatePolicyForm
                onEdit={() => setModified(true)}
                task={target}
                sourcePolicyId={target.policyId ?? undefined}
                useSourceDefaults={props.useSourceDefaults ?? !!props.autoStart}
                preferredPriceRevisionId={props.startWith?.revisionId}
                suggestedStartDate={target.policyEndDate ?? undefined}
                masked={masked}
                disabled={busy || !!pending || !!accepted || conflict}
                onBusy={setFormBusy}
                rejectedPrice={rejectedPrice}
                onSubmit={(review) => {
                  if (
                    lock.current ||
                    pending ||
                    accepted ||
                    conflict ||
                    masked ||
                    props.blocked() ||
                    !props.canOperate()
                  )
                    return;
                  setLastCreate(structuredClone(review));
                  void transmit({
                    target: structuredClone(target),
                    completedFollowup: props.completedFollowup,
                    policy: null,
                    create: structuredClone(review),
                    quote: review.quote ? structuredClone(review.quote) : null,
                    ...(review.price ? { price: structuredClone(review.price) } : {}),
                    url: `/api/renewals/${encodeURIComponent(target.renewalId)}/close-won`,
                    method: 'POST',
                    key: crypto.randomUUID(),
                    body: JSON.stringify({
                      expectedPrimaryTaskId: target.taskId,
                      expectedRenewalVersion: target.renewalVersion,
                      expectedTaskVersion: target.taskVersion,
                      ...(props.completedFollowup ? { completedFollowup: true } : {}),
                      result: {
                        kind: 'CREATE_POLICY',
                        policy: review.policy,
                        ...(review.sourceVehicle ? { sourceVehicle: review.sourceVehicle } : {}),
                      },
                      ...(review.quote ? { acceptedQuoteVersionId: review.quote.version.id } : {}),
                      ...(review.price ? { acceptedPriceSource: review.price.source } : {}),
                      ...(review.differenceReasonCode
                        ? { quoteDifferenceReasonCode: review.differenceReasonCode }
                        : {}),
                    }),
                  });
                }}
              />
              {masked && <p>Bu kaydı görme izniniz doğrulanamadı; ayrıntılar gizlendi.</p>}
              {error && (!conflict || masked || createComparison) && <p role="alert">{error}</p>}
              {pending && (
                <Button disabled={busy} onClick={() => void transmit(pending)}>
                  Aynı poliçe oluşturma isteğini yeniden dene
                </Button>
              )}
              {accepted && (
                <Button disabled={busy} onClick={() => void job((e, c) => verify(accepted, e, c))}>
                  Yalnız oluşturulan poliçe okumalarını yeniden dene
                </Button>
              )}
              {conflict && !pending && !accepted && !createComparison && (
                <RenewalConflict target={target} message={error} masked={masked}>
                  <Button disabled={unresolved} onClick={() => void compareCreate()}>
                    Takibi ve poliçe numarasını kontrol et
                  </Button>
                </RenewalConflict>
              )}
              {createComparison && !masked && (
                <>
                  <FollowupChanges before={target} after={createComparison} />
                  <Button
                    disabled={unresolved}
                    onClick={() => {
                      setTarget({ ...createComparison });
                      setCreateComparison(null);
                      setConflict(false);
                      setError(
                        'Güncel takip açıldı. Poliçe bilgilerini kontrol edip yeniden kaydedin.',
                      );
                    }}
                  >
                    Poliçe bilgilerini yeniden kontrol et
                  </Button>
                </>
              )}
              <Button variant="outline" disabled={unresolved} onClick={exit.requestExit}>
                Poliçelendirmeden vazgeç
              </Button>
            </section>
          </RecordEditorLayout>
        )}
      </>
    );
  return (
    <>
      {!target && (
        <Button
          ref={trigger}
          variant="outline"
          disabled={unresolved || props.blocked()}
          onClick={() => void start()}
        >
          Poliçe zaten kesildi — bağla
        </Button>
      )}
      {target && (
        <RecordEditorLayout
          id={editorId}
          title="Mevcut poliçeyi bağla"
          titleRef={heading}
          back="Sonuca dön"
          onBack={reset}
          locked={unresolved}
          context={
            <p>
              {masked
                ? 'Kayıt ayrıntıları gizlendi.'
                : [
                    target.customerDisplayName,
                    original?.vehicle && vehicleLabel(original.vehicle.details),
                    original?.branch?.name,
                    target.policyNumber,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </p>
          }
        >
          <form
            aria-label="WON mevcut poliçe bağlama"
            className="today-outcome-form"
            onSubmit={(e) => void submit(e)}
          >
            <p>
              Mevcut poliçeyi seçin. Kaydettiğinizde yenileme kazanıldı olarak kapanır ve açık takip
              tamamlanır.
            </p>
            {!masked && (
              <>
                <fieldset disabled={unresolved || conflict}>
                  <legend>Mevcut poliçeyi seç ve doğrula</legend>
                  <label>
                    Plaka veya poliçe numarasıyla ara
                    <input
                      value={search}
                      maxLength={100}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                      }}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setConfirmed(false);
                      }}
                    />
                  </label>
                  <Button
                    type="button"
                    disabled={!original}
                    onClick={() => {
                      setPolicy(null);
                      setQuote(null);
                      setPrice(null);
                      setReason('');
                      setConfirmed(false);
                      setAllocation(false);
                      setAppliedSearch(search.trim());
                      setError('');
                      void job((e, c) => list(target, c, e, search.trim(), null));
                    }}
                  >
                    Poliçeleri ara
                  </Button>
                  <label>
                    Bağlanacak mevcut poliçe
                    <select
                      value={policy?.id ?? ''}
                      disabled={!original}
                      onChange={(e) => void select(e.target.value)}
                    >
                      <option value="">Poliçe seçin</option>
                      {items.map((p) => (
                        <option key={p.id} value={p.id} disabled={p.id === target.policyId}>
                          {[p.labels?.plate, p.labels?.branchName, p.policyNumber, p.endDate]
                            .filter(Boolean)
                            .join(' · ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  {cursor && (
                    <Button
                      type="button"
                      onClick={() => void job((e, c) => list(target, c, e, appliedSearch, cursor))}
                    >
                      Daha fazla poliçe
                    </Button>
                  )}
                  {failedList && (
                    <Button
                      type="button"
                      onClick={() =>
                        void job((e, c) => list(target, c, e, failedList.search, failedList.cursor))
                      }
                    >
                      Poliçe listesini yeniden dene
                    </Button>
                  )}
                  {policy && (
                    <>
                      <p>
                        Yeni poliçe:{' '}
                        {policy.vehicle && (
                          <strong>{vehicleLabel(policy.vehicle.details)} · </strong>
                        )}
                        {policy.policyNumber} — {policy.insurer.name} / {policy.product.name};{' '}
                        {policy.startDate} → {policy.endDate}. Brüt prim:{' '}
                        {completionMoney(policy.grossPremiumMinor, policy.currency)}. Poliçe sürümü:{' '}
                        {policy.version}.
                      </p>
                      <p>
                        Bu poliçenin önceki tahsis toplamı burada gösterilmiyor. Burada yalnız
                        primin tamamı ({completionMoney(policy.grossPremiumMinor, policy.currency)})
                        tahsis edilir. Önceki tahsis varsa kayıt reddedilir; kısmi/paylaşımlı tahsis
                        desteklenmez.
                      </p>
                      <details open={!!quote || !!price}>
                        <summary>Geçmiş bir teklifi bağla (isteğe bağlı)</summary>
                        <Button type="button" onClick={() => void loadQuotes()}>
                          İsteğe bağlı gönderildi kayıtlı teklifleri oku
                        </Button>
                        {(quoteCursor || quoteNext) && (
                          <div className="customer-form-actions">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy || !!pending || !!accepted}
                              onClick={() => void loadQuotes(null)}
                            >
                              İlk teklif sayfası
                            </Button>
                            {quoteNext && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={busy || !!pending || !!accepted}
                                onClick={() => void loadQuotes(quoteNext)}
                              >
                                Diğer teklifler
                              </Button>
                            )}
                          </div>
                        )}
                        <WonPriceOptionStatus
                          prices={prices}
                          reload={() => {
                            if (price) setRequiresSourceChoice(true);
                            setPrice(null);
                            setConfirmed(false);
                            setReason('');
                            prices.reload();
                          }}
                        />
                        {(quotes || matchingPrices.length > 0 || requiresSourceChoice) && (
                          <label>
                            İsteğe bağlı kabul edilecek teklif
                            <select
                              value={price ? priceOptionKey(price) : (quote?.version.id ?? '')}
                              onChange={(e) => {
                                const q = quotes?.find(
                                  (q) => q.current_version_id === e.target.value,
                                );
                                setQuote(q ? eligible(q) : null);
                                setPrice(
                                  matchingPrices.find(
                                    (option) => priceOptionKey(option) === e.target.value,
                                  ) ?? null,
                                );
                                setRequiresSourceChoice(false);
                                setReason('');
                                setConfirmed(false);
                              }}
                            >
                              {requiresSourceChoice && (
                                <option value="" disabled>
                                  Teklifi yeniden seçin
                                </option>
                              )}
                              <option value={requiresSourceChoice ? 'NONE' : ''}>
                                Teklif kaydı olmadan devam et
                              </option>
                              <WonPriceChoices options={matchingPrices} />
                              {quotes?.map((q) => {
                                const v = eligible(q);
                                return v ? (
                                  <option key={q.id} value={v.version.id}>
                                    {q.id} / v{v.version.version_number} —{' '}
                                    {completionMoney(
                                      v.version.gross_premium_minor,
                                      v.version.currency,
                                    )}
                                  </option>
                                ) : null;
                              })}
                            </select>
                          </label>
                        )}
                        {quote || price ? (
                          <>
                            {price && (
                              <p>
                                Müşteri kabulü · {price.insurerName} ·{' '}
                                {completionMoney(price.amountMinor, price.currency)}
                              </p>
                            )}
                            {quote && (
                              <p>
                                Seçili gönderildi kayıtlı teklif sürümü: {quote.version.id}; ürün:{' '}
                                {quote.version.product_id}; prim:{' '}
                                {completionMoney(
                                  quote.version.gross_premium_minor,
                                  quote.version.currency,
                                )}
                                ; geçerlilik: {quote.version.valid_until}. Gönderildi kaydı gerçek
                                mesaj teslimi kanıtı değildir.
                              </p>
                            )}
                            {diff.length > 0 && (
                              <>
                                <p>Teklif/poliçe farkı: {diff.join(' · ')}</p>
                                <label>
                                  Teklif farkının nedeni
                                  <select
                                    value={reason}
                                    onChange={(e) => {
                                      setReason(e.target.value);
                                      setConfirmed(false);
                                    }}
                                  >
                                    <option value="">Neden seçin</option>
                                    <option value="CUSTOMER_CONFIRMED">
                                      Müşterinin onayladığı son poliçe bilgileri farklı
                                    </option>
                                    <option value="PREMIUM_CHANGED">Prim değişti</option>
                                    <option value="CURRENCY_CHANGED">Para birimi değişti</option>
                                    <option value="PRODUCT_CHANGED">Ürün / teminat değişti</option>
                                    <option value="PERIOD_CHANGED">Poliçe dönemi değişti</option>
                                  </select>
                                </label>
                                <p>
                                  Seçtiğiniz neden poliçe ile teklif arasındaki farkla birlikte
                                  kaydedilir.
                                </p>
                              </>
                            )}
                          </>
                        ) : null}
                      </details>
                      <label>
                        <input
                          type="checkbox"
                          checked={allocation}
                          onChange={(e) => {
                            setAllocation(e.target.checked);
                            setConfirmed(false);
                          }}
                        />
                        Seçilen poliçenin priminin tamamını bu yenilemeye tahsis ediyorum
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                        />
                        Kazanıldı sonucunu ve seçtiğim kayıtları onaylıyorum
                      </label>
                      <Button type="submit" disabled={requiresSourceChoice}>
                        Yenilemeyi kazanıldı olarak kaydet
                      </Button>
                    </>
                  )}
                </fieldset>
              </>
            )}
            {masked && <p>Bu kaydı görme izniniz doğrulanamadı; ayrıntılar gizlendi.</p>}
            {error && (!conflict || masked || comparison) && <p role="alert">{error}</p>}
            {busy && <p role="status">Kazanıldı işlemi veya sonuç kontrolü sürüyor…</p>}
            {conflict && !pending && !accepted && !comparison && (
              <RenewalConflict target={target} message={error} masked={masked}>
                <Button type="button" disabled={busy} onClick={() => void compare()}>
                  Takibi ve poliçeyi kontrol et
                </Button>
              </RenewalConflict>
            )}
            {comparison && !masked && (
              <>
                <FollowupChanges before={target} after={comparison.task} />
                {policy?.version !== comparison.policy.version && (
                  <p>Poliçe bilgileri de değişti.</p>
                )}
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setTarget(comparison.task);
                    setComparison(null);
                    setPolicy(null);
                    setQuote(null);
                    setPrice(null);
                    setQuotes(null);
                    setReason('');
                    setConfirmed(false);
                    setAllocation(false);
                    setConflict(false);
                    setError(
                      'Güncel takip açıldı. Poliçeyi ve varsa teklifi yeniden seçip onaylayın.',
                    );
                  }}
                >
                  Poliçeyi yeniden seç
                </Button>
              </>
            )}
            {pending && (
              <Button type="button" disabled={busy} onClick={() => void transmit(pending)}>
                Aynı kazanıldı isteğini yeniden dene
              </Button>
            )}
            {accepted && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => void job((e, c) => verify(accepted, e, c))}
              >
                Yalnız kazanıldı sonucunu kontrol et
              </Button>
            )}
            <Button type="button" variant="outline" disabled={unresolved} onClick={reset}>
              Kazanıldı taslağını açıkça kapat
            </Button>
          </form>
        </RecordEditorLayout>
      )}
    </>
  );
}
