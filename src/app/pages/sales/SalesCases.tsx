import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CustomerActivity } from '../customers/CustomerPresence';
import { CalendarClock } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { BackLink } from '../../components/layout/BackLink';
import type { InsuranceBranchDto, TodayTaskDto } from '../../../shared/types';
import { type SalesCaseDto, type SalesCommandResult } from '../../../shared/sales';
import { Button } from '../../components/ui/button';
import { SavedPolicyReceipt, type SavedPolicy } from '../policies/PolicyNextSteps';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/ui/card';
import { PageHeader } from '../../components/layout/PageContainer';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { customerHistoryReturn, renewalListReturn } from '../customers/customer-history-navigation';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { SalesWriteError, verifySalesCommand, type SalesAttempt } from './sales-write';
import {
  canonicalOccurrence,
  interactionTime,
  localOccurrence,
} from '../today-work/interaction-model';
import { ReturnToWork, useWorkReturnTarget } from '../today-work/work-navigation';
import { useListReturn } from '../../components/layout/use-list-return';
import { RenewalStatus } from '../renewals/RenewalStatus';
import { SalesPricesSection, type PriceRisk } from './SalesPricesSection';
import { SalesLossSection } from './SalesLossSection';
import { remainingCycleDeadline } from '../../../shared/sales-loss';
import { shiftDeadlineDay } from '../renewals/renewal-deadline';
import { SalesIssueSection } from './SalesIssueSection';
import { SalesCaseCorrectionSection } from './SalesCaseCorrectionSection';
import { SalesWonCorrectionSection } from './SalesWonCorrectionSection';
type Page = { items: SalesCaseDto[]; hasMore: boolean; nextCursor: string | null };
type Task = { taskId: string; taskVersion: number; dueAt: string; assigneeMembershipId: string };
const caseSections = [
  ['followup', 'Takip'],
  ['policy', 'Poliçelendirme'],
  ['operations', 'Diğer işlemler'],
  ['prices', 'Fiyat geçmişi'],
] as const;
type CaseSection = (typeof caseSections)[number][0];
const caseStatuses = {
  OPEN: { label: 'Açık çalışma', tone: 'neutral' },
  WON: { label: 'Poliçelendirildi', tone: 'success' },
  LOST: { label: 'Sonuç alınamadı', tone: 'waiting' },
  VOIDED: { label: 'Geçersiz çalışma', tone: 'danger' },
};
const cycleLabel = (value: string) =>
  new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium' }).format(
    new Date(value + 'T12:00:00Z'),
  );
function SalesCaseStatus({ result }: { result: SalesCaseDto['result'] }) {
  if (result === null) return null;
  if (result === 'OPEN' || result === 'WON' || result === 'LOST' || result === 'VOIDED') {
    const { label, tone } = caseStatuses[result];
    return (
      <span className="record-status" data-tone={tone}>
        {label}
      </span>
    );
  }
  return <RenewalStatus state={result} />;
}
function useWrite(onVerified: (r: SalesCommandResult) => Promise<void>) {
  const [pending, setPending] = useState<SalesAttempt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [code, setCode] = useState('');
  const saving = useRef(false),
    live = useRef(true),
    latest = useRef(onVerified);
  latest.current = onVerified;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function send(a: SalesAttempt) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setCode('');
    try {
      const r = await verifySalesCommand(a, (accepted) => {
        if (live.current) setPending(accepted);
      });
      if (!live.current) return;
      await latest.current(r);
      if (live.current) setPending(null);
    } catch (e) {
      if (live.current) {
        if (e instanceof SalesWriteError) {
          setCode(e.code);
          if (e.definitive) setPending(null);
        }
        setError(e instanceof Error ? e.message : 'Kayıt doğrulanamadı.');
      }
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  }
  return {
    pending,
    busy,
    error,
    code,
    locked: busy || !!pending,
    start(url: string, body: unknown) {
      if (pending || saving.current) return;
      const a = { url, body: JSON.stringify(body), key: crypto.randomUUID() };
      setPending(a);
      void send(a);
    },
    retry() {
      if (pending) void send(pending);
    },
  };
}
function WriteNotice({ state }: { state: ReturnType<typeof useWrite> }) {
  return (
    <>
      {state.error && (
        <p role="alert" className="customer-error">
          {state.error}
        </p>
      )}
      {state.busy && <p role="status">Kaydedilen bilgiler kontrol ediliyor…</p>}
      {state.pending && (
        <div className="policy-lifecycle-summary">
          <p>Sonuç doğrulanana kadar bilgiler korunuyor.</p>
          <Button disabled={state.busy} onClick={state.retry}>
            {state.pending.result ? 'Kaydı kontrol et' : 'Tekrar dene'}
          </Button>
        </div>
      )}
    </>
  );
}
/** Admission reuses the selected real renewal Task; the renewal workspace owns all later actions. */
export function RenewalSalesCaseAction({
  task,
  canOperate,
  onRisk,
  onOpened,
  primary = false,
}: {
  task: Pick<
    TodayTaskDto,
    'renewalId' | 'renewalVersion' | 'taskId' | 'taskVersion' | 'customerId' | 'dueAt'
  >;
  canOperate: () => boolean;
  onRisk: (risk: { dirty: boolean; unresolved: boolean }) => void;
  onOpened?: (caseId: string) => void;
  primary?: boolean;
}) {
  const [checking, setChecking] = useState(false),
    [readError, setReadError] = useState(''),
    [saved, setSaved] = useState<string | null>(null);
  const reading = useRef(false);
  const openButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (primary) openButton.current?.focus();
  }, [primary]);
  const state = useWrite(async (r) => {
    const fresh = await readCustomerResource<SalesCaseDto>(
      `/api/sales-cases/${encodeURIComponent(r.caseId)}`,
    );
    if (
      fresh.context !== 'RENEWAL' ||
      fresh.renewalId !== task.renewalId ||
      fresh.customerId !== task.customerId ||
      r.dueAt !== task.dueAt
    )
      throw Error('Yenileme çalışması doğrulanamadı.');
    setSaved(r.caseId);
    onOpened?.(r.caseId);
  });
  useEffect(() => {
    onRisk({ dirty: false, unresolved: checking || state.locked });
  }, [checking, state.locked, onRisk]);
  async function open() {
    if (reading.current || state.locked || !canOperate()) return;
    reading.current = true;
    setChecking(true);
    setReadError('');
    try {
      const page = await readCustomerResource<Page>(
        `/api/sales-cases?renewalId=${encodeURIComponent(task.renewalId)}&result=ALL&limit=1`,
      );
      if (!Array.isArray(page.items)) throw Error('Çalışma bilgisi doğrulanamadı.');
      const existing = page.items.find(
        (c) =>
          c.context === 'RENEWAL' &&
          c.renewalId === task.renewalId &&
          c.customerId === task.customerId,
      );
      if (existing) {
        setSaved(existing.id);
        onOpened?.(existing.id);
      } else
        state.start(`/api/customers/${encodeURIComponent(task.customerId)}/sales-cases`, {
          context: 'RENEWAL',
          renewalId: task.renewalId,
          expectedVersion: task.renewalVersion,
          expectedPrimaryTaskId: task.taskId,
          expectedPrimaryTaskVersion: task.taskVersion,
        });
    } catch (e) {
      setReadError(e instanceof Error ? e.message : 'Çalışma bilgisi okunamadı.');
    } finally {
      reading.current = false;
      setChecking(false);
    }
  }
  return (
    <section className="policy-lifecycle-summary" aria-label="Yenileme teklif çalışması">
      <h3>Teklif çalışması</h3>
      <p>
        Mevcut yenilemenin teklif çalışmasını açın. Takip ve poliçelendirme bu yenilemede devam
        eder.
      </p>
      {readError && <p role="alert">{readError}</p>}
      {checking && <p role="status">Mevcut çalışma kontrol ediliyor…</p>}
      <WriteNotice state={state} />
      {saved ? (
        <>
          <p role="status">Yenileme çalışması hazır.</p>
          <Button asChild variant="outline">
            <Link to={`/sales-cases/${encodeURIComponent(saved)}`}>Çalışmaya git</Link>
          </Button>
        </>
      ) : (
        <Button
          type="button"
          ref={openButton}
          variant={primary ? 'default' : 'outline'}
          disabled={checking || state.locked || !canOperate()}
          onClick={() => void open()}
        >
          Teklif çalışmasını aç
        </Button>
      )}
    </section>
  );
}
export function SalesCasesSection({
  customer,
  profileSummaryReady = true,
  historyOnly = true,
}: {
  customer: { id: string; displayName: string; archivedAt: string | null };
  profileSummaryReady?: boolean;
  historyOnly?: boolean;
}) {
  const [cursor, setCursor] = useState<string | null>(null),
    [opened, setOpened] = useState(false),
    [branch, setBranch] = useState(''),
    [cycle, setCycle] = useState(''),
    [due, setDue] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [validation, setValidation] = useState(''),
    [saved, setSaved] = useState<string | null>(null);
  const editorId = useId();
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const newTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (opened) editorHeading.current?.focus();
  }, [opened]);
  const list = useCustomerResource<Page>(
    `/api/sales-cases?customerId=${encodeURIComponent(customer.id)}&limit=20${historyOnly ? '&result=ALL' : ''}${branch ? '&branchId=' + encodeURIComponent(branch) : ''}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
  );
  const { tableRegion, rememberPosition, listPositionKey } = useListReturn(
    !!list.data && profileSummaryReady,
  );
  const catalogs = useCustomerResource<readonly InsuranceBranchDto[]>(
    opened ? '/api/catalogs/branches' : null,
  );
  const state = useWrite(async (r) => {
    const c = await readCustomerResource<SalesCaseDto>(`/api/sales-cases/${r.caseId}`),
      t = await readCustomerResource<Task>(`/api/sales-cases/${r.caseId}/task`);
    if (
      c.customerId !== customer.id ||
      c.branchId !== branch ||
      c.version < r.caseVersion ||
      t.taskId !== r.taskId ||
      t.taskVersion < r.taskVersion
    )
      throw Error('Çalışma ve takip kaydı henüz doğrulanamadı.');
    setSaved(r.caseId);
    setOpened(false);
    setCursor(null);
    setBranch('');
    setCycle('');
    setDue('');
    setConfirmed(false);
    list.reload();
    requestAnimationFrame(() => newTrigger.current?.focus({ preventScroll: true }));
  });
  function closeCreation() {
    if (state.locked) return;
    setOpened(false);
    setValidation('');
    requestAnimationFrame(() => newTrigger.current?.focus({ preventScroll: true }));
  }
  const needsConfirm =
    state.code === 'SIMILAR_OPEN_CASES' ||
    (Array.isArray(list.data?.items) && list.data.items.some((s) => s.branchId === branch));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const when = canonicalOccurrence(due);
    if (!when) {
      setValidation('Geçerli takip zamanı seçin.');
      return;
    }
    setValidation('');
    state.start(`/api/customers/${encodeURIComponent(customer.id)}/sales-cases`, {
      context: 'NEW_BUSINESS',
      branchId: branch,
      cycleDate: cycle || null,
      dateBasis: cycle ? 'KNOWN_END_DATE' : 'MANUAL',
      followup: { dueAt: when },
      confirmSimilar: confirmed,
    });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{historyOnly ? 'Teklif geçmişi' : 'Teklif çalışmaları'}</CardTitle>
      </CardHeader>
      <CardContent>
        <CustomerNumberGuard
          protectSearch
          dirty={opened && (!!branch || !!cycle || !!due)}
          unresolved={state.locked}
          label="Teklif çalışması"
        />
        {!historyOnly && !opened && <p>Teklif tutarlarını ve sonraki aramayı kaydedin.</p>}
        {saved && (
          <p role="status">
            Çalışma ve takip kaydedildi.{' '}
            <Link
              to={`/sales-cases/${encodeURIComponent(saved)}`}
              state={{ salesOriginCustomerId: customer.id, listPositionKey }}
              data-list-return-target={saved}
              onClick={rememberPosition}
            >
              Çalışmayı aç
            </Link>
          </p>
        )}
        <WriteNotice state={state} />
        {!historyOnly && !opened && !customer.archivedAt && (
          <Button
            ref={newTrigger}
            onClick={() => {
              setOpened(true);
              setSaved(null);
            }}
          >
            Yeni teklif çalışması
          </Button>
        )}
        {opened && (
          <RecordEditorLayout
            id={editorId}
            title="Yeni teklif çalışması"
            titleRef={editorHeading}
            back="Teklif çalışmalarına dön"
            onBack={closeCreation}
            locked={state.locked}
            context={<p>{customer.displayName}</p>}
          >
            <form
              className="customer-edit-form sales-case-form"
              aria-label="Yeni teklif çalışması"
              method="post"
              action={`/api/customers/${customer.id}/sales-cases`}
              onSubmit={submit}
            >
              {validation && <p role="alert">{validation}</p>}
              {catalogs.error && (
                <p role="alert">
                  Branşlar yüklenemedi. <Button onClick={catalogs.reload}>Yeniden dene</Button>
                </p>
              )}
              <fieldset disabled={state.locked}>
                <legend>Çalışma ve takip bilgileri</legend>
                <div className="customer-form-grid">
                  <div>
                    <label htmlFor="sales-branch">Branş (zorunlu)</label>
                    <select
                      id="sales-branch"
                      name="branchId"
                      required
                      value={branch}
                      onChange={(e) => {
                        setBranch(e.target.value);
                        setCursor(null);
                        setConfirmed(false);
                      }}
                    >
                      <option value="">Seçin</option>
                      {(Array.isArray(catalogs.data) ? catalogs.data : [])
                        .filter((b) => b.status === 'ACTIVE')
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="sales-cycle">Mevcut dönem sonu (biliniyorsa)</label>
                    <input
                      id="sales-cycle"
                      name="cycleDate"
                      type="date"
                      value={cycle}
                      onChange={(e) => setCycle(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="sales-due">Takip zamanı · İstanbul (zorunlu)</label>
                    <input
                      id="sales-due"
                      name="dueAt"
                      type="datetime-local"
                      required
                      value={due}
                      onChange={(e) => {
                        setDue(e.target.value);
                        setValidation('');
                      }}
                    />
                  </div>
                </div>
                {due &&
                  canonicalOccurrence(due) &&
                  canonicalOccurrence(due)! < new Date().toISOString() && (
                    <p>Geçmiş bir takip zamanı seçtiniz; kayıt geciken işlerde görünecek.</p>
                  )}
                {needsConfirm && (
                  <label className="company-primary-choice">
                    <input
                      type="checkbox"
                      name="confirmSimilar"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    Açık çalışmaları inceledim; bu ayrı bir ihtiyaç.
                  </label>
                )}
              </fieldset>
              <div className="customer-form-actions record-editor-actions">
                <Button type="submit" disabled={state.locked}>
                  Çalışmayı ve takibi kaydet
                </Button>
                <Button variant="outline" disabled={state.locked} onClick={closeCreation}>
                  Vazgeç
                </Button>
              </div>
            </form>
          </RecordEditorLayout>
        )}
        {list.loading && <p role="status">Çalışmalar yükleniyor…</p>}
        {list.error && (
          <p role="alert">
            {list.error.message}{' '}
            <Button variant="outline" onClick={list.reload}>
              Yeniden dene
            </Button>
          </p>
        )}
        {Array.isArray(list.data?.items) && (
          <div className="sales-case-list" ref={tableRegion}>
            {list.data.items.length === 0 ? (
              <p>{historyOnly ? 'Kayıtlı teklif yok.' : 'Açık teklif çalışması yok.'}</p>
            ) : (
              list.data.items.map((c) => (
                <article className="sales-case-row" key={c.id}>
                  <strong>
                    <Link
                      className="customer-name"
                      to={`/sales-cases/${encodeURIComponent(c.id)}`}
                      state={{ salesOriginCustomerId: customer.id, listPositionKey }}
                      data-list-return-target={c.id}
                      onClick={rememberPosition}
                    >
                      {c.branchName} ·{' '}
                      {c.context === 'RENEWAL' ? 'Yenileme çalışması' : 'Teklif çalışması'}
                    </Link>
                  </strong>
                  <SalesCaseStatus result={c.result} />
                  {c.cycleDate && <small>Dönem sonu {cycleLabel(c.cycleDate)}</small>}
                </article>
              ))
            )}
          </div>
        )}
        {(cursor || list.data?.hasMore) && (
          <div className="customer-form-actions">
            <Button
              variant="outline"
              disabled={state.locked || !cursor}
              onClick={() => setCursor(null)}
            >
              İlk sayfa
            </Button>
            <Button
              variant="outline"
              disabled={state.locked || !list.data?.nextCursor}
              onClick={() => setCursor(list.data?.nextCursor ?? null)}
            >
              Sonraki sayfa
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
function SalesCase({ id }: { id: string }) {
  const route = useLocation();
  const customerOrigin: unknown = route.state?.trackingCustomer;
  const customerLink =
    typeof customerOrigin === 'string' &&
    customerOrigin.length > 0 &&
    customerOrigin.length <= 128 &&
    !/[/?#]|^\.{1,2}$/.test(customerOrigin)
      ? { to: '/customers/' + encodeURIComponent(customerOrigin), state: {} }
      : undefined;
  const renewalQueue =
    (route.state?.inbox === true ? customerLink : undefined) ?? renewalListReturn(route.state);
  const navigate = useNavigate();
  const fromInbox = !!renewalQueue && route.state?.inbox === true;
  const [returnMessage, setReturnMessage] = useState('');

  const workReturn = useWorkReturnTarget();
  const summary = useCustomerResource<SalesCaseDto>(`/api/sales-cases/${encodeURIComponent(id)}`),
    task = useCustomerResource<Task>(
      summary.data?.context === 'NEW_BUSINESS' && summary.data.result === 'OPEN'
        ? `/api/sales-cases/${encodeURIComponent(id)}/task`
        : null,
    );
  const [opened, setOpened] = useState(false),
    [due, setDue] = useState(''),
    [reason, setReason] = useState('CALL_AGAIN'),
    [notes, setNotes] = useState(''),
    [message, setMessage] = useState(''),
    [validation, setValidation] = useState('');
  const [requestedSection, setSection] = useState<CaseSection | undefined>(
    route.state?.salesReturnSection === 'followup'
      ? 'followup'
      : renewalQueue &&
          (route.state?.salesReturnSection === 'policy' ||
            route.state?.salesReturnSection === 'operations')
        ? route.state.salesReturnSection
        : undefined,
  );
  const followupEditorId = useId();
  const [priceRisk, setPriceRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const [lossRisk, setLossRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const [issueRisk, setIssueRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const [correctionRisk, setCorrectionRisk] = useState<PriceRisk>({
    dirty: false,
    unresolved: false,
  });
  const [voidVerified, setVoidVerified] = useState(false);
  const [reopenedTaskId, setReopenedTaskId] = useState<string | null>(null);
  const [issuedPolicy, setIssuedPolicy] = useState<SavedPolicy | null>(null);
  const [issueRequest, setIssueRequest] = useState<{ revisionId: string; taskId: string }>();
  const issueActive = issueRisk.dirty || issueRisk.unresolved;
  const correctionActive = correctionRisk.dirty || correctionRisk.unresolved;
  const customerId = summary.data?.customerId;
  useEffect(() => {
    if (
      !fromInbox ||
      !renewalQueue ||
      (customerLink && customerOrigin !== customerId) ||
      !returnMessage ||
      issueActive ||
      lossRisk.dirty ||
      lossRisk.unresolved
    )
      return;
    void navigate(renewalQueue.to, {
      replace: true,
      state: {
        ...(issuedPolicy ? { savedPolicy: issuedPolicy } : renewalQueue.state),
        renewalNotice: returnMessage,
      },
    });
  }, [
    customerLink,
    customerOrigin,
    customerId,
    fromInbox,
    renewalQueue,
    returnMessage,
    issueActive,
    lossRisk,
    issuedPolicy,
    navigate,
  ]);
  const historyReturn = customerHistoryReturn(route.state, customerId);
  const fromCustomer = customerId && route.state?.salesOriginCustomerId === customerId;
  const customerTarget = customerId && `/customers/${encodeURIComponent(customerId)}?section=sales`;
  const listKey: unknown = fromCustomer ? route.state?.listPositionKey : undefined;
  const listReturn =
    customerTarget && typeof listKey === 'string'
      ? { to: customerTarget, state: { listPositionKey: listKey } }
      : undefined;
  const record = summary.data;
  const deadline = record && remainingCycleDeadline(record.cycleDate, record.predecessorCaseId);
  const latestFollowup = deadline ? shiftDeadlineDay(deadline, -1) + 'T23:59' : undefined;
  const newBusinessOpen = record?.context === 'NEW_BUSINESS' && record.result === 'OPEN';
  const tracking = !!(record?.isExternal || record?.predecessorCaseId);
  const section = requestedSection ?? (tracking && newBusinessOpen ? 'followup' : 'prices');
  useEffect(() => {
    if (record && !newBusinessOpen && (section === 'followup' || section === 'policy')) {
      setSection('prices');
    }
  }, [record, newBusinessOpen, section]);
  const recordName = record
    ? [record.customerName, record.branchName, record.trackedPlate, record.trackingLabel]
        .filter(Boolean)
        .join(' · ')
    : '';
  const period = record?.cycleDate ? ` · Dönem sonu ${cycleLabel(record.cycleDate)}` : '';
  const followupTrigger = useRef<HTMLButtonElement>(null);
  const followupHeading = useRef<HTMLHeadingElement>(null);
  const restoreFollowupFocus = useRef(false);
  useEffect(() => {
    if (opened) followupHeading.current?.focus();
  }, [opened]);
  const onLossRisk = useCallback(
    (risk: PriceRisk) =>
      setLossRisk((old) =>
        old.dirty === risk.dirty && old.unresolved === risk.unresolved ? old : risk,
      ),
    [],
  );
  const onPriceRisk = useCallback(
    (risk: PriceRisk) =>
      setPriceRisk((old) =>
        old.dirty === risk.dirty && old.unresolved === risk.unresolved ? old : risk,
      ),
    [],
  );
  const state = useWrite(async (r) => {
    if (r.caseId !== id) throw Error('Yanıt çalışma ile eşleşmedi.');
    const { signal } = new AbortController();
    const [freshTask, freshCase] = await Promise.all([
      task.prepareUpdate(signal),
      summary.prepareUpdate(signal),
    ]);
    if (freshTask.data.taskId !== r.taskId || freshTask.data.taskVersion < r.taskVersion)
      throw Error('Takip zamanı doğrulanamadı.');
    if (freshCase.data.id !== r.caseId || freshCase.data.version < r.caseVersion)
      throw Error('Teklif çalışmasının güncel kaydı doğrulanamadı.');
    freshTask.apply();
    freshCase.apply();
    setOpened(false);
    setDue('');
    setNotes('');
    setMessage('Takip zamanı güncellendi.');
    restoreFollowupFocus.current = true;
  });
  useEffect(() => {
    const trigger = followupTrigger.current;
    if (
      !opened &&
      !state.locked &&
      section === 'followup' &&
      restoreFollowupFocus.current &&
      trigger &&
      !trigger.disabled
    ) {
      trigger.focus({ preventScroll: true });
      restoreFollowupFocus.current = false;
    }
  }, [opened, state.locked, section, task.data]);
  function closeFollowup() {
    if (state.locked) return;
    restoreFollowupFocus.current = true;
    setOpened(false);
    setValidation('');
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const when = canonicalOccurrence(due);
    if (!when || !summary.data || !task.data) {
      setValidation('Geçerli takip zamanı seçin.');
      return;
    }
    if (latestFollowup && (due > latestFollowup || when <= new Date().toISOString())) {
      setValidation('İleri bir saat seçin. Takip vade gününden önce olmalı.');
      return;
    }
    setValidation('');
    state.start(`/api/sales-cases/${id}/followup`, {
      expectedCaseVersion: summary.data.version,
      expectedTaskId: task.data.taskId,
      expectedTaskVersion: task.data.taskVersion,
      dueAt: when,
      reasonCode: reason,
      notes: notes.trim() || null,
    });
  }
  return (
    <div className="customer-modern sales-modern sales-record-page">
      <CustomerNumberGuard
        protectSearch
        dirty={
          (opened && !!due) ||
          priceRisk.dirty ||
          lossRisk.dirty ||
          issueRisk.dirty ||
          correctionRisk.dirty
        }
        unresolved={
          state.locked ||
          priceRisk.unresolved ||
          lossRisk.unresolved ||
          issueRisk.unresolved ||
          correctionRisk.unresolved
        }
        label={priceRisk.dirty || priceRisk.unresolved ? 'Teklif kaydı' : 'Takip planı'}
        returnTarget={renewalQueue ?? historyReturn ?? workReturn ?? listReturn}
      />
      {customerId && route.state?.trackingCustomer === customerId ? (
        <BackLink to={'/customers/' + encodeURIComponent(customerId)}>Müşteriye dön</BackLink>
      ) : renewalQueue ? (
        <BackLink to={renewalQueue.to} state={renewalQueue.state}>
          Yenilemelere dön
        </BackLink>
      ) : historyReturn ? (
        <BackLink to={historyReturn.to} state={historyReturn.state}>
          Müşteri geçmişine dön
        </BackLink>
      ) : workReturn || !customerTarget || (!fromCustomer && !summary.data?.renewalId) ? (
        <ReturnToWork fallback />
      ) : fromCustomer ? (
        <BackLink to={customerTarget} state={listReturn?.state}>
          Teklif çalışmalarına dön
        </BackLink>
      ) : (
        <BackLink to={`/renewals/${encodeURIComponent(summary.data!.renewalId!)}`}>
          Yenilemeye dön
        </BackLink>
      )}
      <PageHeader
        title={summary.data?.customerName ?? 'Teklif çalışması'}
        description={
          record && (tracking || fromInbox)
            ? [
                'Vade takibi',
                record.branchName,
                record.trackedPlate,
                record.trackingLabel,
                record.cycleDate ? cycleLabel(record.cycleDate) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : record
              ? `Teklif çalışması · ${record.branchName}${period}`
              : undefined
        }
        status={record && <SalesCaseStatus result={record.result} />}
      />
      {record && tracking && route.state?.trackingCustomer !== record.customerId && (
        <Link to={'/customers/' + encodeURIComponent(record.customerId)}>Müşteri kartı</Link>
      )}
      {summary.data && <CustomerActivity customerId={summary.data.customerId} />}
      {message && <p role="status">{message}</p>}
      {voidVerified && <p role="status">Çalışma geçersiz kılındı ve bağlı takip kapatıldı.</p>}
      {reopenedTaskId && (
        <p role="status">
          Çalışma yeniden açıldı ve yeni takip oluşturuldu.{' '}
          <Link to={`/tasks/${encodeURIComponent(reopenedTaskId)}`}>Yeni takibi aç</Link>
        </p>
      )}
      {issuedPolicy ? (
        <SavedPolicyReceipt
          {...issuedPolicy}
          message="Poliçe kaydı doğrulandı ve takip kapatıldı."
        />
      ) : record?.result === 'WON' && record.issuedPolicyId ? (
        <SavedPolicyReceipt policyId={record.issuedPolicyId} customerId={record.customerId} />
      ) : null}
      {summary.loading && <p role="status">Çalışma yükleniyor…</p>}
      {summary.error && <p role="alert">{summary.error.message}</p>}
      {summary.data && (
        <>
          <div
            hidden={
              !!renewalQueue &&
              route.state?.inbox &&
              newBusinessOpen &&
              (section === 'policy' || section === 'operations')
            }
            className="workspace-tabs sales-record-tabs"
            role="group"
            aria-label="Teklif çalışması bölümü"
          >
            {caseSections.map(([key, label]) =>
              (key === 'followup' || key === 'policy') && !newBusinessOpen ? null : (
                <Button
                  key={key}
                  variant="ghost"
                  aria-pressed={section === key}
                  onClick={() => setSection(key)}
                >
                  {tracking && key === 'operations' ? 'Sonuçlandır' : label}
                </Button>
              ),
            )}
          </div>
          <div className="sales-record-section" hidden={section !== 'prices'}>
            <SalesPricesSection
              caseId={id}
              customerId={summary.data.customerId}
              recordName={recordName}
              caseVersion={summary.data.version}
              onRisk={onPriceRisk}
              guardNavigation={false}
              historyOnly
              active={section === 'prices'}
              onIssue={
                newBusinessOpen && task.data
                  ? (revisionId) => {
                      if (!task.data || issueActive || priceRisk.dirty || priceRisk.unresolved)
                        return;
                      setIssueRequest({ revisionId, taskId: task.data.taskId });
                      setSection('policy');
                    }
                  : undefined
              }
              canOperate={() =>
                !opened &&
                !state.locked &&
                !lossRisk.dirty &&
                !lossRisk.unresolved &&
                !issueActive &&
                !correctionActive
              }
              onChanged={summary.revalidate}
            />
          </div>
          <div className="sales-record-section" hidden={section !== 'operations'}>
            {((!historyReturn && !fromCustomer && customerTarget) ||
              summary.data.predecessorCaseId ||
              summary.data.renewalId) && (
              <div className="customer-form-actions sales-record-links">
                {!historyReturn && !fromCustomer && customerTarget && (
                  <Button asChild variant="outline">
                    <Link to={customerTarget}>Müşterinin teklif çalışmalarını aç</Link>
                  </Button>
                )}
                {summary.data.renewalId && (
                  <Button asChild variant="outline">
                    <Link to={`/renewals/${encodeURIComponent(summary.data.renewalId)}`}>
                      Yenileme detayını aç
                    </Link>
                  </Button>
                )}
                {summary.data.predecessorCaseId && (
                  <Button asChild variant="outline">
                    <Link to={`/sales-cases/${encodeURIComponent(summary.data.predecessorCaseId)}`}>
                      Önceki dönem çalışmasını aç
                    </Link>
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="sales-record-section" hidden={section !== 'policy'}>
            {newBusinessOpen && task.loading && <p role="status">Takip bilgileri yükleniyor…</p>}
            {newBusinessOpen && !task.loading && !task.data && (
              <div role="alert">
                <p>
                  Poliçelendirme için açık takip ve işlem yetkisi gerekiyor. Takip bilgileri
                  doğrulanamadı.
                </p>
                <Button variant="outline" onClick={task.reload}>
                  Takibi tekrar kontrol et
                </Button>
              </div>
            )}
            {summary.data.context === 'NEW_BUSINESS' &&
              summary.data.result === 'OPEN' &&
              task.data && (
                <SalesIssueSection
                  returnLabel={
                    customerOrigin === customerId && customerId ? 'Müşteriye dön' : undefined
                  }
                  returnToList={
                    renewalQueue
                      ? () => void navigate(renewalQueue.to, { state: renewalQueue.state })
                      : undefined
                  }
                  directCreate={
                    !!renewalQueue && route.state?.inbox === true && section === 'policy'
                  }
                  tracking={{
                    label: recordName,
                    startDate:
                      record?.dateBasis === 'KNOWN_END_DATE'
                        ? (record.cycleDate ?? undefined)
                        : undefined,
                  }}
                  caseId={id}
                  expectedTaskId={task.data.taskId}
                  issueRequest={issueRequest}
                  onDismissRequest={() => {
                    setIssueRequest(undefined);
                    setSection('prices');
                  }}
                  canOperate={() =>
                    !opened &&
                    !state.locked &&
                    !priceRisk.dirty &&
                    !priceRisk.unresolved &&
                    !lossRisk.dirty &&
                    !lossRisk.unresolved &&
                    !correctionActive
                  }
                  onRisk={setIssueRisk}
                  onChanged={(result) => {
                    setIssueRisk({ dirty: false, unresolved: false });
                    setIssueRequest(undefined);
                    setReopenedTaskId(null);
                    if (customerId) setIssuedPolicy({ policyId: result.policyId, customerId });
                    if (fromInbox) {
                      setReturnMessage('Poliçe kaydı doğrulandı ve takip kapatıldı.');
                      return;
                    }
                    setSection('prices');
                    task.reload();
                    summary.reload();
                  }}
                />
              )}
          </div>
          <div className="sales-record-section" hidden={section !== 'followup'}>
            {summary.data.context === 'NEW_BUSINESS' && summary.data.result === 'OPEN' && (
              <Card className="sales-followup-card">
                <CardHeader>
                  <CardTitle>{tracking ? 'Vade takibi' : 'Teklif takibi'}</CardTitle>
                </CardHeader>
                <CardContent>
                  <WriteNotice state={state} />
                  {state.code === 'CONFLICT' && (
                    <Button
                      variant="outline"
                      disabled={state.locked}
                      onClick={() => {
                        summary.reload();
                        task.reload();
                      }}
                    >
                      Taslağı koru, güncel takibi kontrol et
                    </Button>
                  )}
                  {task.loading && <p role="status">Takip bilgileri yükleniyor…</p>}
                  {task.error && <p>Bu vade kapanmış veya işlem yetkiniz yok.</p>}
                  {task.data && (
                    <>
                      {!opened && (
                        <div className="sales-followup-summary">
                          <p>
                            <span>
                              <CalendarClock size={17} aria-hidden="true" /> Sonraki takip
                            </span>
                            <strong>{interactionTime(task.data.dueAt)}</strong>
                          </p>
                          <div className="customer-form-actions">
                            <Button
                              ref={followupTrigger}
                              disabled={
                                state.locked ||
                                priceRisk.dirty ||
                                priceRisk.unresolved ||
                                lossRisk.dirty ||
                                lossRisk.unresolved ||
                                issueActive ||
                                correctionActive
                              }
                              onClick={() => {
                                setDue(localOccurrence(task.data!.dueAt).slice(0, 16));
                                setNotes('');
                                setValidation('');
                                setOpened(true);
                              }}
                            >
                              Takip zamanını değiştir
                            </Button>
                            <Button asChild variant="outline">
                              <Link
                                to={`/tasks/${encodeURIComponent(task.data.taskId)}`}
                                state={{
                                  salesOriginCaseId: id,
                                  salesOriginState: {
                                    ...route.state,
                                    salesReturnSection: 'followup',
                                  },
                                }}
                              >
                                Takip ayrıntıları
                              </Link>
                            </Button>
                          </div>
                        </div>
                      )}
                      {opened && (
                        <RecordEditorLayout
                          id={followupEditorId}
                          title="Takip zamanını değiştir"
                          titleRef={followupHeading}
                          back="Takibe dön"
                          onBack={closeFollowup}
                          locked={state.locked}
                          context={<p>{recordName}</p>}
                        >
                          <form
                            className="customer-edit-form sales-case-form"
                            aria-label="Takip zamanını değiştir"
                            method="post"
                            action={`/api/sales-cases/${id}/followup`}
                            onSubmit={submit}
                          >
                            {validation && <p role="alert">{validation}</p>}
                            <fieldset disabled={state.locked}>
                              <legend>Yeni takip planı</legend>
                              <label htmlFor="case-due">Takip zamanı · İstanbul (zorunlu)</label>
                              <input
                                id="case-due"
                                name="dueAt"
                                type="datetime-local"
                                max={latestFollowup}
                                required
                                value={due}
                                onChange={(e) => {
                                  setDue(e.target.value);
                                  setValidation('');
                                }}
                              />
                              <label htmlFor="case-reason">Takip nedeni</label>
                              <select
                                id="case-reason"
                                name="reason"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                              >
                                <option value="CALL_AGAIN">Tekrar aranacak</option>
                                <option value="CUSTOMER_RESPONSE_PENDING">
                                  Müşterinin yanıtı bekleniyor
                                </option>
                                <option value="DOCUMENTS_PENDING">Evrak bekleniyor</option>
                              </select>
                              <label htmlFor="case-notes">Kısa not (isteğe bağlı)</label>
                              <textarea
                                id="case-notes"
                                name="notes"
                                rows={3}
                                maxLength={500}
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                              />
                            </fieldset>
                            <div className="customer-form-actions record-editor-actions">
                              <Button type="submit" disabled={state.locked}>
                                Takip planını kaydet
                              </Button>
                              <Button
                                variant="outline"
                                disabled={state.locked}
                                onClick={closeFollowup}
                              >
                                Vazgeç
                              </Button>
                            </div>
                          </form>
                        </RecordEditorLayout>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
          <div className="sales-record-section" hidden={section !== 'operations'}>
            {summary.data.context === 'NEW_BUSINESS' && (
              <SalesLossSection
                returnLabel={
                  customerOrigin === customerId && customerId ? 'Müşteriye dön' : undefined
                }
                returnToList={
                  renewalQueue
                    ? () => void navigate(renewalQueue.to, { state: renewalQueue.state })
                    : undefined
                }
                directLoss={
                  !!renewalQueue && route.state?.inbox === true && section === 'operations'
                }
                tracking={tracking}
                caseId={id}
                recordName={recordName}
                result={summary.data.result ?? 'OPEN'}
                canOperate={() =>
                  !opened &&
                  !state.locked &&
                  !priceRisk.dirty &&
                  !priceRisk.unresolved &&
                  !issueActive &&
                  !correctionActive
                }
                onRisk={onLossRisk}
                onChanged={(nextDate) => {
                  if (fromInbox) {
                    setReturnMessage(
                      nextDate
                        ? 'Yenilenmedi. Sonraki vade ' +
                            cycleLabel(nextDate) +
                            ' olarak kaydedildi.'
                        : 'Yenilenmedi. Yeni takip açılmadı.',
                    );
                    return;
                  }
                  summary.reload();
                  task.reload();
                  setReopenedTaskId(null);
                  setMessage('Sonuç kaydedildi.');
                }}
              />
            )}
            {summary.data.context === 'NEW_BUSINESS' &&
              summary.data.result === 'OPEN' &&
              !fromInbox &&
              task.data && (
                <SalesCaseCorrectionSection
                  operation="void"
                  caseId={id}
                  recordName={recordName}
                  taskId={task.data.taskId}
                  canOperate={() =>
                    !opened &&
                    !state.locked &&
                    !priceRisk.dirty &&
                    !priceRisk.unresolved &&
                    !lossRisk.dirty &&
                    !lossRisk.unresolved &&
                    !issueActive
                  }
                  onRisk={setCorrectionRisk}
                  onChanged={() => {
                    setCorrectionRisk({ dirty: false, unresolved: false });
                    setReopenedTaskId(null);
                    setVoidVerified(true);
                    task.reload();
                    summary.reload();
                  }}
                />
              )}
            {summary.data.context === 'NEW_BUSINESS' &&
              summary.data.result === 'WON' &&
              !reopenedTaskId && (
                <SalesWonCorrectionSection
                  caseId={id}
                  latestFollowup={latestFollowup}
                  canOperate={() =>
                    !opened &&
                    !state.locked &&
                    !priceRisk.dirty &&
                    !priceRisk.unresolved &&
                    !lossRisk.dirty &&
                    !lossRisk.unresolved &&
                    !issueActive
                  }
                  onRisk={setCorrectionRisk}
                  onChanged={(taskId) => {
                    setCorrectionRisk({ dirty: false, unresolved: false });
                    setIssuedPolicy(null);
                    setReopenedTaskId(taskId);
                    summary.reload();
                  }}
                />
              )}
            {summary.data.context === 'NEW_BUSINESS' && summary.data.result === 'LOST' && (
              <SalesCaseCorrectionSection
                operation="reopen"
                latestFollowup={latestFollowup}
                caseId={id}
                recordName={recordName}
                canOperate={() =>
                  !opened &&
                  !state.locked &&
                  !priceRisk.dirty &&
                  !priceRisk.unresolved &&
                  !lossRisk.dirty &&
                  !lossRisk.unresolved &&
                  !issueActive
                }
                onRisk={setCorrectionRisk}
                onChanged={(taskId) => {
                  setCorrectionRisk({ dirty: false, unresolved: false });
                  setReopenedTaskId(taskId);
                  summary.reload();
                }}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
export default function SalesCasePage() {
  const { caseId = '' } = useParams();
  return <SalesCase key={caseId} id={caseId} />;
}
