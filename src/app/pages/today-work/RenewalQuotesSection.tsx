import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ApiResponse, SelectableCatalogsDto } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { RecordDetails } from '../../components/workspace/RecordDetails';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { QuoteComparisonTable } from './QuoteComparisonTable';
import { Input } from '../../components/ui/input';
import { parseAppError } from '../../App';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import { MONEY_INPUT_HELP } from '../../lib/monetary';
import { QuoteSentOperation } from './QuoteSentOperation';
import {
  quoteDraft,
  quotePayload,
  quoteMatches,
  exactQuoteUrl,
  savedPayload,
  type QuoteHistory,
  type QuoteRecord,
  type QuoteDraft,
  type VersionPayload,
} from './quote-model';
export interface QuoteRisk {
  dirty: boolean;
  unresolved: boolean;
}
interface Props {
  active?: boolean;
  renewalId: string;
  renewalVersion: number;
  renewalOpen: boolean;
  recordName?: string;
  canOperate: () => boolean;
  compareRenewal: (signal: AbortSignal) => Promise<number | null>;
  onRisk: (risk: QuoteRisk) => void;
}
type Kind = 'create' | 'version';
interface Form {
  kind: Kind;
  openingRenewalVersion: number;
  openingQuoteVersion: number | null;
  offerInsurerId: string;
  offerProductId: string;
  renewalId: string;
  renewalVersion: number;
  quoteId: string | null;
  quoteVersion: number | null;
  nextNumber: number;
  branchId: string;
  knownQuoteIds: string[];
  knownVersionIds: string[];
  draft: QuoteDraft;
  confirmed: boolean;
  needsCompare: boolean;
  comparison: string | null;
  eligible: boolean;
}
interface Result {
  operationId: string;
  quoteId: string;
  quoteVersionId: string;
  versionNumber: number;
  status: string;
}
interface Attempt {
  kind: Kind;
  url: string;
  method: 'POST';
  body: string;
  key: string;
  snapshot: Form;
  payload: VersionPayload;
}
function id(s: unknown): s is string {
  return typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 128;
}
function validResult(r: Result, a: Attempt) {
  return (
    !!r &&
    id(r.operationId) &&
    id(r.quoteId) &&
    id(r.quoteVersionId) &&
    r.status === 'DRAFT' &&
    r.versionNumber === a.snapshot.nextNumber &&
    (a.kind === 'create'
      ? !a.snapshot.knownQuoteIds.includes(r.quoteId)
      : r.quoteId === a.snapshot.quoteId) &&
    !a.snapshot.knownVersionIds.includes(r.quoteVersionId)
  );
}
function historyShape(h: QuoteHistory) {
  if (!h || !Array.isArray(h.quotes) || !h.defaultVersion) return false;
  if (
    h.historyMode === 'SUMMARY' &&
    (h.quotes.length > 50 ||
      typeof h.hasMore !== 'boolean' ||
      !(
        h.nextCursor === null ||
        (typeof h.nextCursor === 'string' && h.nextCursor.length <= 1800)
      ) ||
      h.hasMore !== !!h.nextCursor ||
      h.quotes.some(
        (q) =>
          !q.versions?.some((v) => v.id === q.current_version_id) ||
          q.versions.length > 4 ||
          q.events?.length > 3 ||
          !Number.isSafeInteger(q.versionCount) ||
          q.versionCount !== q.versions.find((v) => v.id === q.current_version_id)?.version_number,
      ))
  )
    return false;
  try {
    quoteDraft(h.defaultVersion);
    return h.quotes.every(
      (q) =>
        id(q.id) &&
        Number.isSafeInteger(q.version) &&
        q.version > 0 &&
        typeof q.status === 'string' &&
        Array.isArray(q.versions) &&
        Array.isArray(q.events) &&
        q.versions.every(
          (v) =>
            id(v.id) &&
            Number.isSafeInteger(v.version_number) &&
            Number.isSafeInteger(v.gross_premium_minor) &&
            v.gross_premium_minor >= 0,
        ),
    );
  } catch {
    return false;
  }
}
function QuoteWorkspace(props: Props) {
  const editorId = useId();
  const root = `/api/renewals/${encodeURIComponent(props.renewalId)}/quotes`;
  const [cursor, setCursor] = useState<string | null>(null);
  const [opened, setOpened] = useState(false),
    [data, setData] = useState<QuoteHistory | null>(null),
    [catalogs, setCatalogs] = useState<SelectableCatalogsDto | null>(null),
    [names, setNames] = useState<Record<string, string>>({}),
    [form, setForm] = useState<Form | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [success, setSuccess] = useState(''),
    [catalogError, setCatalogError] = useState('');
  const [createPending, setCreatePending] = useState<Attempt | null>(null),
    [versionPending, setVersionPending] = useState<Attempt | null>(null),
    [saved, setSaved] = useState<{ attempt: Attempt; result: Result } | null>(null);
  const [sentRisk, setSentRisk] = useState<QuoteRisk>({ dirty: false, unresolved: false });
  const sentRiskRef = useRef(sentRisk);
  const pending = createPending ?? versionPending,
    lock = useRef(false),
    epoch = useRef(0),
    readGeneration = useRef(0),
    controllers = useRef(new Set<AbortController>()),
    formHeading = useRef<HTMLHeadingElement>(null),
    historyHeading = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const returnAction = useRef<string | null>(null);
  const risk: QuoteRisk = {
    dirty: !!form || sentRisk.dirty,
    unresolved: !!pending || !!saved || (busy && !!form) || sentRisk.unresolved,
  };
  useEffect(() => {
    props.onRisk(risk);
  }, [risk.dirty, risk.unresolved, props.onRisk]);
  useEffect(
    () => () => {
      epoch.current++;
      for (const c of controllers.current) c.abort();
    },
    [],
  );
  useEffect(() => {
    if (form) formHeading.current?.focus();
  }, [form?.kind, form?.quoteId]);
  useEffect(() => {
    if (form || busy || !props.active || !returnAction.current) return;
    const action = Array.from(
      sectionRef.current?.querySelectorAll<HTMLButtonElement>('[data-quote-action]') ?? [],
    ).find((button) => button.dataset.quoteAction === returnAction.current && !button.disabled);
    returnAction.current = null;
    (action ?? historyHeading.current)?.focus();
  }, [form, busy, props.active]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (risk.dirty || risk.unresolved) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [risk.dirty, risk.unresolved]);
  function setPending(a: Attempt | null, kind: Kind) {
    if (kind === 'create') setCreatePending(a);
    else setVersionPending(a);
  }
  async function readCatalogs(signal: AbortSignal, h: QuoteHistory) {
    try {
      const cats = await readCustomerResource<SelectableCatalogsDto>(
        '/api/catalogs/selectable',
        signal,
      );
      if (![cats.insurers, cats.products, cats.branches, cats.paymentMethods].every(Array.isArray))
        throw new Error('CATALOG_SHAPE');
      const resolved: Record<string, string> = {};
      for (const insurer of cats.insurers) resolved[insurer.id] = insurer.name;
      for (const q of h.quotes)
        for (const v of q.versions) if (v.insurer_name) resolved[v.insurer_id] = v.insurer_name;
      // Resolve authorized historical insurer labels only for this selected renewal; never invent names.
      for (const missing of new Set(
        h.quotes
          .flatMap((q) => q.versions.map((v) => v.insurer_id))
          .filter((key) => id(key) && !resolved[key]),
      )) {
        try {
          const row = await readCustomerResource<{ id: string; name: string }>(
            `/api/catalogs/resolve/insurer/${encodeURIComponent(missing)}`,
            signal,
          );
          if (row.id === missing && typeof row.name === 'string') resolved[missing] = row.name;
        } catch {
          if (signal.aborted) throw new Error('ABORTED');
        }
      }
      return { catalogs: cats, names: resolved };
    } catch {
      return null;
    }
  }
  async function load(
    proof?: { attempt: Attempt; result: Result },
    compare = false,
    pageCursor: string | null = cursor,
  ) {
    if (lock.current && !proof) return;
    const e = epoch.current,
      g = ++readGeneration.current,
      c = new AbortController();
    controllers.current.add(c);
    setBusy(true);
    setError('');
    try {
      const url = proof
        ? exactQuoteUrl(
            root,
            proof.result.quoteId,
            proof.result.quoteVersionId,
            proof.result.operationId,
          )
        : compare && form?.kind === 'version'
          ? exactQuoteUrl(root, form.quoteId!)
          : pageCursor
            ? `${root}?cursor=${encodeURIComponent(pageCursor)}`
            : root;
      const h = await readCustomerResource<QuoteHistory>(url, c.signal);
      if (!historyShape(h)) throw new Error('HISTORY_SHAPE');
      if (e !== epoch.current || c.signal.aborted || g !== readGeneration.current) return;
      setCursor(proof || (compare && form?.kind === 'version') ? null : pageCursor);
      if (proof) {
        const { attempt: a, result: r } = proof,
          q = h.quotes.find((q) => q.id === r.quoteId),
          v = q?.versions.find((v) => v.id === r.quoteVersionId);
        if (
          !q ||
          !v ||
          v.version_number !== r.versionNumber ||
          !quoteMatches(v, a.payload) ||
          !q.versions.some(
            (item) =>
              item.version_number === 1 &&
              item.insurer_id === a.payload.insurerId &&
              item.product_id === a.payload.productId,
          ) ||
          !q.versions.some((item) => item.id === q.current_version_id) ||
          q.version < (a.kind === 'create' ? 1 : a.snapshot.quoteVersion! + 1) ||
          (q.version === (a.kind === 'create' ? 1 : a.snapshot.quoteVersion! + 1) &&
            (q.current_version_id !== r.quoteVersionId || q.status !== 'DRAFT'))
        )
          throw new Error('READBACK_PROOF_MISSING');
        setData(h);
        setSaved(null);
        setForm(null);
        setSuccess('Teklif kaydedildi ve geçmiş güncellendi.');
        historyHeading.current?.focus();
        return;
      }
      const labels: Record<string, string> = {};
      for (const q of h.quotes)
        for (const v of q.versions)
          if (typeof v.insurer_name === 'string' && v.insurer_name.trim())
            labels[v.insurer_id] = v.insurer_name;
      // History already carries the insurer name on newer records. Older rows
      // may still need the authorized catalog to resolve missing labels.
      const missingLabel = h.quotes.some((q) => q.versions.some((v) => !labels[v.insurer_id]));
      const cat = props.renewalOpen || missingLabel ? await readCatalogs(c.signal, h) : null;
      if (e !== epoch.current || c.signal.aborted || g !== readGeneration.current) return;
      setCatalogs(cat?.catalogs ?? null);
      setNames({ ...labels, ...(cat?.names ?? {}) });
      setCatalogError(
        cat || !props.renewalOpen
          ? ''
          : 'Teklif kataloglarına erişilemiyor. Geçmiş salt okunabilir; yeni yazım için yetkili kataloglar gerekir.',
      );
      setData(h);
      if (compare && form) {
        const version = await props.compareRenewal(c.signal);
        if (e !== epoch.current || c.signal.aborted || g !== readGeneration.current) return;
        const target = form.kind === 'version' ? h.quotes.find((q) => q.id === form.quoteId) : null;
        const eligible =
          version !== null &&
          props.renewalOpen &&
          (form.kind === 'create' ||
            (!!target &&
              target.status !== 'ACCEPTED' &&
              !!target.current_version_id &&
              target.versions.some(
                (v) =>
                  v.version_number === 1 &&
                  v.insurer_id === form.offerInsurerId &&
                  v.product_id === form.offerProductId,
              )));
        setForm((old) =>
          old
            ? {
                ...old,
                renewalVersion: version ?? old.renewalVersion,
                quoteVersion: target?.version ?? old.quoteVersion,
                nextNumber: target
                  ? Math.max(...target.versions.map((v) => v.version_number)) + 1
                  : old.nextNumber,
                knownQuoteIds: h.quotes.map((q) => q.id),
                knownVersionIds: h.quotes.flatMap((q) => q.versions.map((v) => v.id)),
                confirmed: false,
                needsCompare: false,
                eligible,
                comparison: eligible
                  ? `Güncel yenileme v${version}${target ? `, teklif v${target.version}` : ''} okundu. Taslak korunur; alanları karşılaştırıp yeniden onaylayın.`
                  : 'Teklif veya işlem yetkiniz değişti. Taslağınız başka bir teklife aktarılmadı. Güncel teklifi kontrol edin.',
              }
            : null,
        );
      }
    } catch (cause) {
      if (e !== epoch.current || c.signal.aborted || g !== readGeneration.current) return;
      const denied = cause instanceof CustomerReadError && [401, 403, 404].includes(cause.status);
      if (denied) {
        setData(null);
        setCatalogs(null);
        setNames({});
      }
      setError(
        proof
          ? 'Teklif kaydı kabul edildi; geçmişteki sonucu henüz doğrulayamadık. Yalnız sonucu kontrol edin; teklif yeniden oluşturulmayacak.'
          : denied
            ? 'Teklif geçmişine erişilemiyor. İletişim ve görev izinleri ayrıdır. Taslak varsa yalnız bu bölümün belleğinde korunur.'
            : 'Teklif geçmişi yüklenemedi. Yetkili okumayı yeniden deneyin.',
      );
    } finally {
      controllers.current.delete(c);
      if (e === epoch.current && g === readGeneration.current) setBusy(false);
    }
  }
  function open(kind: Kind, q?: QuoteRecord, trigger?: HTMLButtonElement) {
    if (
      !data ||
      !catalogs ||
      lock.current ||
      pending ||
      saved ||
      form ||
      sentRiskRef.current.dirty ||
      sentRiskRef.current.unresolved ||
      !props.renewalOpen ||
      !props.canOperate()
    )
      return;
    const current = q?.versions.find((v) => v.id === q.current_version_id);
    const original = q?.versions.find((v) => v.version_number === 1);
    if (kind === 'version' && (!q || q.status === 'ACCEPTED' || !current || !original)) return;
    returnAction.current = trigger?.dataset.quoteAction ?? null;
    setSuccess('');
    setError('');
    setForm({
      kind,
      openingRenewalVersion: props.renewalVersion,
      openingQuoteVersion: q?.version ?? null,
      offerInsurerId: original?.insurer_id ?? data.defaultVersion.insurerId,
      offerProductId: original?.product_id ?? data.defaultVersion.productId,
      renewalId: props.renewalId,
      renewalVersion: props.renewalVersion,
      quoteId: q?.id ?? null,
      quoteVersion: q?.version ?? null,
      nextNumber: q ? Math.max(...q.versions.map((v) => v.version_number)) + 1 : 1,
      branchId: data.defaultVersion.branchId,
      knownQuoteIds: data.quotes.map((q) => q.id),
      knownVersionIds: data.quotes.flatMap((q) => q.versions.map((v) => v.id)),
      draft: quoteDraft(
        current && original
          ? {
              ...savedPayload(current),
              insurerId: original.insurer_id,
              productId: original.product_id,
              branchId: original.branch_id,
            }
          : data.defaultVersion,
      ),
      confirmed: false,
      needsCompare: false,
      comparison: null,
      eligible: true,
    });
  }
  async function send(a: Attempt) {
    if (lock.current || saved || !props.canOperate()) return;
    lock.current = true;
    setBusy(true);
    setPending(a, a.kind);
    setError('');
    setSuccess('');
    const e = epoch.current,
      c = new AbortController();
    controllers.current.add(c);
    try {
      const token = await getCsrfToken(c.signal);
      if (e !== epoch.current || c.signal.aborted) return;
      const r = await fetch(a.url, {
        method: a.method,
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token,
          'Idempotency-Key': a.key,
        },
        body: a.body,
      });
      if (e !== epoch.current) return;
      if (r.status === 401) {
        parseAppError(401);
        return;
      }
      const envelope = (await r.json().catch(() => null)) as ApiResponse<Result> | null;
      if (e !== epoch.current) return;
      if (!r.ok) {
        if (r.status >= 500 || [408, 429].includes(r.status)) throw new Error('UNCERTAIN');
        setPending(null, a.kind);
        if (r.status === 403) invalidateCsrfToken();
        if ([403, 404].includes(r.status)) {
          setData(null);
          setCatalogs(null);
          setNames({});
        }
        setForm((old) =>
          old
            ? {
                ...old,
                confirmed: false,
                needsCompare: [403, 404, 409].includes(r.status) || old.needsCompare,
              }
            : old,
        );
        setError(
          r.status === 409
            ? 'Teklif veya yenileme durumu değişti. Taslak korundu; güncel yetkili bilgileri karşılaştırıp yeniden onaylayın.'
            : parseAppError(r.status, envelope && !envelope.success ? envelope.error : undefined)
                .message,
        );
        return;
      }
      if (!envelope?.success || !validResult(envelope.data, a)) throw new Error('UNCERTAIN');
      setPending(null, a.kind);
      const proof = { attempt: a, result: envelope.data };
      setSaved(proof);
      await load(proof);
    } catch {
      if (e === epoch.current && !c.signal.aborted)
        setError(
          'Teklifin kaydedildiğini doğrulayamadık. Bilgileriniz duruyor. Yeni teklif açmadan aynı işlemi tekrar deneyin. Bu sayfadan çıkmak işlemi iptal etmez.',
        );
    } finally {
      controllers.current.delete(c);
      lock.current = false;
      if (e === epoch.current) setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !form ||
      !data ||
      !catalogs ||
      busy ||
      lock.current ||
      pending ||
      saved ||
      form.needsCompare ||
      sentRiskRef.current.dirty ||
      sentRiskRef.current.unresolved ||
      !form.eligible ||
      !props.canOperate()
    )
      return;
    if (!form.confirmed) {
      setError('Yeni kalıcı kayıt için açık onay gerekir.');
      return;
    }
    const payload = quotePayload(form.draft, catalogs, form.branchId);
    if (
      form.kind === 'version' &&
      (form.draft.insurerId !== form.offerInsurerId || form.draft.productId !== form.offerProductId)
    ) {
      setError(
        'Farklı şirket veya ürün için ayrı teklif oluşturun. Bu hedefin şirket/ürün kimliği sabittir.',
      );
      return;
    }
    if (!payload) {
      setError(
        'Etkin katalog ilişkileri, gerçek kapsam tarihleri, gelecekteki İstanbul geçerlilik zamanı, ISO para birimi, tam kuruş tutarı, taksit ve en fazla1000 karakter koşulları denetleyin.',
      );
      return;
    }
    const body =
      form.kind === 'create'
        ? { expectedRenewalVersion: form.renewalVersion, version: payload }
        : { expectedQuoteVersion: form.quoteVersion, version: payload };
    void send({
      kind: form.kind,
      url: form.kind === 'create' ? root : `${root}/${encodeURIComponent(form.quoteId!)}/versions`,
      method: 'POST',
      body: JSON.stringify(body),
      key: crypto.randomUUID(),
      snapshot: structuredClone(form),
      payload,
    });
  }
  const locked = busy || !!pending || !!saved || sentRisk.dirty || sentRisk.unresolved;
  const changed = (key: keyof QuoteDraft, value: string) =>
    setForm((old) =>
      old
        ? {
            ...old,
            draft: {
              ...old.draft,
              [key]: value,
              ...(key === 'insurerId' || key === 'branchId' ? { productId: '' } : {}),
            },
            confirmed: false,
          }
        : old,
    );
  const textField = (key: keyof QuoteDraft, label: string, type = 'text') => (
    <>
      <label htmlFor={'quote-' + key}>{label}</label>
      <Input
        id={'quote-' + key}
        type={type}
        step={key === 'validUntil' ? '0.001' : undefined}
        value={form!.draft[key]}
        onChange={(e) => changed(key, e.target.value)}
      />
    </>
  );
  const selectField = (
    key: keyof QuoteDraft,
    label: string,
    rows: readonly { id: string; name: string }[],
  ) => {
    const value = form!.draft[key];
    return (
      <>
        <label htmlFor={'quote-' + key}>{label}</label>
        <select
          id={'quote-' + key}
          value={value}
          disabled={
            form?.kind === 'version' &&
            (key === 'insurerId' || key === 'productId' || key === 'branchId')
          }
          onChange={(e) => changed(key, e.target.value)}
        >
          <option value="">Açıkça seçin</option>
          {value && !rows.some((row) => row.id === value) && (
            <option value={value} disabled>
              Önceki değer seçilebilir katalogda yok
            </option>
          )}
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
      </>
    );
  };
  useEffect(() => {
    if (props.active && !opened) {
      setOpened(true);
      void load();
    }
  }, [props.active, opened]);
  function closeEditor() {
    if (locked) return;
    setForm(null);
    setError('');
    setSuccess('');
  }
  return (
    <section ref={sectionRef} className="renewal-interactions quote-section" aria-label="Teklifler">
      <h3 ref={historyHeading} tabIndex={-1}>
        Teklifler
      </h3>
      {props.renewalOpen && !form && (
        <p className="today-state-help">
          Çalışanın elle kaydettiği şirket tekliflerini karşılaştırın veya yeni bir teklif ekleyin.
        </p>
      )}
      {props.renewalOpen && !form && (
        <p className="quote-history-help">
          Sigorta şirketlerinden otomatik fiyat alınmaz. Her satır ayrı bir şirket teklifidir. Fiyat
          güncellendiğinde önceki fiyat korunur.
        </p>
      )}
      <div className="quote-section-actions">
        {data && !form && props.renewalOpen && (
          <Button
            data-quote-action="create"
            disabled={locked || !catalogs}
            onClick={(event) => open('create', undefined, event.currentTarget)}
          >
            Yeni teklif
          </Button>
        )}
        {!opened ? (
          <Button
            variant="outline"
            onClick={() => {
              setOpened(true);
              void load();
            }}
          >
            Teklif geçmişini aç
          </Button>
        ) : (
          <Button variant="outline" disabled={locked || !!form} onClick={() => void load()}>
            Kayıtlı teklifleri yenile
          </Button>
        )}
        {busy && (
          <span
            className="crm-read-progress"
            role="status"
            aria-label={form ? 'Teklif işlemi sürüyor' : 'Teklifler yükleniyor'}
          >
            •••
          </span>
        )}
        {error && <p role="alert">{error}</p>}
        {success && (
          <p role="status" data-tone="positive">
            {success}
          </p>
        )}
        {catalogError && <p>{catalogError}</p>}
        {opened && props.renewalOpen && (
          <QuoteSentOperation
            renewalId={props.renewalId}
            renewalOpen={props.renewalOpen}
            history={data}
            insurerNames={names}
            blocked={busy || !!form || !!pending || !!saved}
            canOperate={() => !lock.current && !form && !pending && !saved && props.canOperate()}
            compareRenewal={props.compareRenewal}
            onHistory={(history) => {
              setCursor(null);
              setData(history);
            }}
            onDenied={() => {
              setData(null);
              setCatalogs(null);
              setNames({});
            }}
            onRisk={(next) => {
              if (next.dirty && !sentRiskRef.current.dirty) setSuccess('');
              sentRiskRef.current = next;
              setSentRisk((old) =>
                old.dirty === next.dirty && old.unresolved === next.unresolved ? old : next,
              );
            }}
          />
        )}
      </div>
      {pending && (
        <Button disabled={busy} onClick={() => void send(pending)}>
          Aynı {pending.kind === 'create' ? 'teklif' : 'sürüm'} isteğini yeniden dene
        </Button>
      )}
      {saved && (
        <Button disabled={busy} onClick={() => void load(saved)}>
          Teklif geçmişini kontrol et
        </Button>
      )}
      {form && (
        <>
          <RecordDetails title="Teklif kayıt bilgileri">
            <p>
              Taslak yalnız bellektedir.{' '}
              {form.kind === 'create'
                ? 'Bu yenilemeye yeni bir teklif eklenecek.'
                : `Teklifin ${form.nextNumber}. sürümü kaydedilecek. Önceki fiyatlar geçmişte kalacak.`}
              {form.kind === 'version' &&
                ' Şirket/ürün kimliği sabittir; farklı alternatif için ayrı yeni teklif oluşturun.'}
            </p>
          </RecordDetails>
          {form.needsCompare && !locked && (
            <Button variant="outline" onClick={() => void load(undefined, true)}>
              Güncel teklif durumunu karşılaştır
            </Button>
          )}
          {form.comparison && <p role="status">{form.comparison}</p>}
        </>
      )}
      {data && (
        <>
          {form && catalogs && (
            <RecordEditorLayout
              id={editorId}
              title={form.kind === 'create' ? 'Yeni teklif belgesi' : 'Yeni teklif sürümü'}
              titleRef={formHeading}
              back="Teklif belgelerine dön"
              onBack={closeEditor}
              locked={locked}
              context={<p>{props.recordName ?? 'Yenileme teklifi'}</p>}
            >
              <form
                className="interaction-form quote-form"
                aria-label={form.kind === 'create' ? 'Yeni teklif formu' : 'Teklif revizyon formu'}
                noValidate
                onSubmit={submit}
              >
                <p>Teklif belgesindeki kapsam, prim ve geçerlilik bilgilerini girin.</p>
                <fieldset disabled={locked || form.needsCompare || !form.eligible}>
                  {selectField(
                    'insurerId',
                    'Teklif sigorta şirketi',
                    catalogs.insurers.filter((i) => i.status === 'ACTIVE'),
                  )}
                  {selectField(
                    'branchId',
                    'Teklif branşı',
                    catalogs.branches.filter(
                      (b) => b.id === form.branchId && b.status === 'ACTIVE',
                    ),
                  )}
                  {selectField(
                    'productId',
                    'Teklif ürünü',
                    catalogs.products.filter(
                      (p) =>
                        p.status === 'ACTIVE' &&
                        p.insurerId === form.draft.insurerId &&
                        p.branchId === form.draft.branchId,
                    ),
                  )}
                  {selectField(
                    'paymentMethodId',
                    'Teklif ödeme yöntemi',
                    catalogs.paymentMethods.filter((m) => m.status === 'ACTIVE'),
                  )}
                  {textField('startDate', 'Teklif kapsam başlangıcı', 'date')}
                  {textField('endDate', 'Teklif kapsam bitişi', 'date')}
                  {textField('validUntil', 'Teklif geçerlilik sonu (İstanbul)', 'datetime-local')}
                  {textField('premium', 'Teklif brüt primi (ana birim)')}
                  <p>{MONEY_INPUT_HELP}</p>
                  {textField('currency', 'Teklif para birimi (ISO)')}
                  {textField('installmentCount', 'Teklif taksit sayısı (yoksa boş)')}
                  <label htmlFor="quote-terms">Teklif koşulları</label>
                  <textarea
                    id="quote-terms"
                    maxLength={1000}
                    value={form.draft.termsSummary}
                    onChange={(e) => changed('termsSummary', e.target.value)}
                  />
                  <label className="interaction-confirm">
                    <input
                      type="checkbox"
                      checked={form.confirmed}
                      onChange={(e) =>
                        setForm((old) => (old ? { ...old, confirmed: e.target.checked } : old))
                      }
                    />
                    {form.kind === 'create'
                      ? 'Yeni teklif kaydını oluşturmayı onaylıyorum'
                      : 'Mevcut sürümü değiştirmeden yeni sürüm oluşturmayı onaylıyorum'}
                  </label>
                </fieldset>
                <div className="crm-action-footer record-editor-actions">
                  <Button disabled={locked || form.needsCompare || !form.eligible} type="submit">
                    {form.kind === 'create' ? 'Teklifi oluştur' : 'Revizyonu kaydet'}
                  </Button>
                  <Button type="button" variant="outline" onClick={closeEditor} disabled={locked}>
                    Vazgeç
                  </Button>
                </div>
              </form>
            </RecordEditorLayout>
          )}
          <div className="quote-history" hidden={!!form}>
            {!!data.quotes.length && (
              <QuoteComparisonTable
                data={data}
                renewalId={props.renewalId}
                names={names}
                disabled={locked || !catalogs}
                canRevise={!form && props.renewalOpen}
                onRevise={(quote, trigger) => open('version', quote, trigger)}
              />
            )}

            {!data.quotes.length && <p>Henüz teklif kaydı bulunmuyor.</p>}
            {(cursor || data.hasMore || data.selectedQuoteId) && (
              <div className="customer-form-actions">
                {(cursor || data.selectedQuoteId) && (
                  <Button
                    variant="outline"
                    disabled={locked || !!form}
                    onClick={() => void load(undefined, false, null)}
                  >
                    İlk teklif sayfası
                  </Button>
                )}
                {data.nextCursor && (
                  <Button
                    variant="outline"
                    disabled={locked || !!form}
                    onClick={() => void load(undefined, false, data.nextCursor!)}
                  >
                    Diğer teklifler
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
export function RenewalQuotesSection(props: Props) {
  return <QuoteWorkspace key={props.renewalId} {...props} />;
}
