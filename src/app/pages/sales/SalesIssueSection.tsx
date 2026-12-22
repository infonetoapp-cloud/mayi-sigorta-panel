import { useOperationExit } from '../today-work/useOperationExit';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  issuePolicyContextSchema,
  issuePolicyResultSchema,
  issuePolicySchema,
  type IssuePolicyCommand,
  type IssuePolicyContext,
  type IssuePolicyResult,
} from '../../../shared/sales-issued-policy';
import type { ApiResponse } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import { WonCreatePolicyForm, type CreateReview } from '../today-work/WonCreatePolicyForm';
import { SalesLinkPolicyForm, type LinkReview } from './SalesLinkPolicyForm';

type Risk = { dirty: boolean; unresolved: boolean };
type Attempt = { command: IssuePolicyCommand; body: string; key: string; accepted: boolean };
type Mode = IssuePolicyCommand['result']['kind'];
const rejectionText: Record<string, string> = {
  PRICE_ACCEPTANCE_INVALID:
    'Fiyat değişmiş veya müşteri kabulü geri alınmış olabilir. Güncel fiyatı yeniden seçin.',
  PRICE_POLICY_MISMATCH: 'Kabul edilen fiyatın şirketi ile poliçenin şirketi eşleşmiyor.',
  POLICY_DIFFERENCE_REASON_REQUIRED: 'Teklif ile poliçe arasındaki farkın nedenini seçin.',
  POLICY_TARGET_INVALID: 'Seçtiğiniz poliçe artık bu çalışma için uygun değil.',
  CONFLICT:
    'Takip, fiyat veya poliçe az önce değişti. Güncel bilgileri açıp yazdıklarınızı kontrol edin.',
};
const endSession = () => {
  invalidateCsrfToken();
  document.dispatchEvent(new Event('mayi-session-ended'));
};

export function SalesIssueSection({
  directCreate,
  returnToList,
  returnLabel = 'Yenilemelere dön',
  tracking,
  caseId,
  expectedTaskId,
  issueRequest,
  onDismissRequest,
  canOperate,
  onRisk,
  onChanged,
}: {
  directCreate?: boolean;
  returnToList?: () => void;
  returnLabel?: string;
  tracking?: { label: string; startDate?: string };
  caseId: string;
  expectedTaskId: string;
  issueRequest?: { revisionId: string; taskId: string };
  onDismissRequest?: () => void;
  canOperate: () => boolean;
  onRisk: (risk: Risk) => void;
  onChanged: (result: IssuePolicyResult) => void;
}) {
  const root = `/api/sales-cases/${encodeURIComponent(caseId)}`;
  const editorId = useId();
  const [context, setContext] = useState<IssuePolicyContext | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [pending, setPending] = useState<Attempt | null>(null);
  const [completed, setCompleted] = useState<IssuePolicyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [masked, setMasked] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const active = useRef(false),
    working = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null),
    alert = useRef<HTMLParagraphElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const directOpened = useRef(false);
  const handledRequest = useRef<typeof issueRequest>(undefined);
  const [modified, setModified] = useState(false);
  const direct = directCreate && !issueRequest && mode === 'CREATE_POLICY';
  const unresolved = busy || formBusy || !!pending;
  function closeEditor() {
    if (unresolved) return;
    if (direct && returnToList) {
      returnToList();
      return;
    }
    setModified(false);
    setContext(null);
    setMode(null);
    setError('');
    setMasked(false);
    setRefreshRequired(false);
    setRevision(0);
    if (issueRequest) onDismissRequest?.();
    else requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(
    () => onRisk({ dirty: !!context && (!direct || modified), unresolved }),
    [context, unresolved, onRisk, direct, modified],
  );
  useEffect(() => {
    if (context) heading.current?.focus();
  }, [context, mode]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  useEffect(() => {
    if (directCreate && !directOpened.current && !issueRequest && !context && canOperate()) {
      directOpened.current = true;
      void load('CREATE_POLICY');
      return;
    }
    if (!issueRequest || handledRequest.current === issueRequest || context || !canOperate())
      return;
    handledRequest.current = issueRequest;
    void load();
  });
  async function load(requested?: Mode) {
    if (working.current || pending || !canOperate()) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const fresh = issuePolicyContextSchema.parse(
        await readCustomerResource(root + '/issue-context'),
      );
      if (!active.current) return;
      if (
        fresh.caseId !== caseId ||
        fresh.taskId !== expectedTaskId ||
        (issueRequest && fresh.taskId !== issueRequest.taskId) ||
        (context &&
          (fresh.customerId !== context.customerId || fresh.branchId !== context.branchId))
      ) {
        setMasked(true);
        throw Error('Bu takip az önce değişti. Formu kapatıp güncel hâlini açın.');
      }
      setContext(fresh);
      if (!context && issueRequest && fresh.canCreate) setMode('CREATE_POLICY');
      else if (!context && requested && (requested !== 'CREATE_POLICY' || fresh.canCreate))
        setMode(requested);
      setMasked(mode === 'CREATE_POLICY' && !fresh.canCreate);
      setRefreshRequired(false);
      if (context) setRevision((value) => value + 1);
    } catch (cause) {
      if (!active.current) return;
      if (cause instanceof CustomerReadError && [401, 403, 404].includes(cause.status))
        setMasked(true);
      setError(
        cause instanceof Error && !(cause instanceof CustomerReadError) && !('issues' in cause)
          ? cause.message
          : 'Poliçelendirme bilgileri okunamadı. Takibi ve işlem yetkinizi kontrol edin.',
      );
    } finally {
      working.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function send(attempt: Attempt) {
    if (working.current || masked || !canOperate()) return;
    working.current = true;
    setBusy(true);
    setError('');
    let accepted = attempt.accepted;
    try {
      if (!accepted) {
        const csrf = await getCsrfToken();
        const reply = await fetch(root + '/issue-policy', {
          method: 'POST',
          body: attempt.body,
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': attempt.key,
          },
        });
        if (!active.current) return;
        if (!reply.ok) {
          if ([408, 429].includes(reply.status) || reply.status >= 500) throw Error('UNCERTAIN');
          const envelope = (await reply.json().catch(() => null)) as ApiResponse<unknown> | null;
          if (!active.current) return;
          const code = envelope && !envelope.success ? envelope.error.code : '';
          if (code === 'IDEMPOTENCY_CONFLICT') throw Error('UNCERTAIN');
          setPending(null);
          if (reply.status === 401) endSession();
          if (reply.status === 403) invalidateCsrfToken();
          if ([401, 403, 404].includes(reply.status)) setMasked(true);
          setRefreshRequired(true);
          setError(
            rejectionText[code] ??
              'Poliçelendirme tamamlanamadı. Güncel takip ve poliçe bilgilerini kontrol edin.',
          );
          return;
        }
        accepted = true;
        setPending({ ...attempt, accepted: true });
      }
      const verified = await fetch(root + '/issue-operation', {
        cache: 'no-store',
        headers: { 'idempotency-key': attempt.key },
      });
      if (!active.current) return;
      if (verified.status === 401) endSession();
      if (!verified.ok) throw Error('UNVERIFIED');
      const response = (await verified.json()) as ApiResponse<unknown>;
      const result = issuePolicyResultSchema.parse(response.success ? response.data : null);
      const command = attempt.command;
      if (
        result.caseId !== caseId ||
        result.caseVersion !== command.expectedCaseVersion + 1 ||
        result.taskId !== command.expectedTaskId ||
        result.taskVersion !== command.expectedTaskVersion + 1 ||
        (command.result.kind === 'LINK_POLICY'
          ? result.createdPolicy ||
            result.policyId !== command.result.policyId ||
            result.policyVersion !== command.result.expectedPolicyVersion
          : !result.createdPolicy || result.policyVersion !== 1)
      )
        throw Error('UNVERIFIED');
      if (!active.current) return;
      setPending(null);
      setContext(null);
      setMode(null);
      setCompleted(result);
      onChanged(result);
    } catch {
      if (active.current)
        setError(
          accepted
            ? 'Kayıt alındı. Sonuç henüz doğrulanamadı. Kayıtlı sonucu tekrar kontrol edin.'
            : 'Kayıt sonucu belirsiz. Aynı işlem bilgileriyle tekrar kontrol edebilirsiniz.',
        );
    } finally {
      working.current = false;
      if (active.current) setBusy(false);
    }
  }

  function submit(review: CreateReview | LinkReview, result: IssuePolicyCommand['result']) {
    if (!context || pending || working.current || refreshRequired || masked || !canOperate())
      return;
    const price = review.price?.source;
    if (
      price &&
      (price.caseId !== context.caseId || price.expectedCaseVersion !== context.caseVersion)
    ) {
      setRefreshRequired(true);
      setError('Fiyat kaydı güncellendi. Güncel bilgileri yükleyip seçimi yeniden kontrol edin.');
      return;
    }
    const command = issuePolicySchema.safeParse({
      expectedCaseVersion: context.caseVersion,
      expectedTaskId: context.taskId,
      expectedTaskVersion: context.taskVersion,
      source: price
        ? {
            kind: price.kind,
            revisionId: price.revisionId,
            acceptanceEventId: price.acceptanceEventId,
          }
        : { kind: 'NO_QUOTE', reason: review.noQuoteReason },
      result,
      ...(review.differenceReasonCode ? { differenceReasonCode: review.differenceReasonCode } : {}),
    });
    if (!command.success) {
      setError('Poliçe ve teklif seçimini kontrol edin.');
      return;
    }
    const attempt = {
      command: command.data,
      body: JSON.stringify(command.data),
      key: crypto.randomUUID(),
      accepted: false,
    };
    setPending(attempt);
    void send(attempt);
  }

  const exit = useOperationExit(
    issueRequest ? 'offer' : direct ? 'policy' : undefined,
    modified,
    unresolved,
    closeEditor,
  );
  if (completed)
    return (
      <p role="status">
        {completed.createdPolicy
          ? 'Yeni poliçe kaydedildi ve takip kapatıldı.'
          : 'Mevcut poliçe bağlandı ve takip kapatıldı.'}{' '}
        <Link to={`/policies/${encodeURIComponent(completed.policyId)}`}>Poliçeyi aç</Link>
      </p>
    );

  return (
    <section className="today-outcome-form" aria-label="Yeni iş poliçelendirme">
      {!context && tracking && !issueRequest ? (
        <div className="customer-form-actions">
          <Button
            ref={trigger}
            type="button"
            disabled={unresolved || !canOperate()}
            onClick={() => void load('CREATE_POLICY')}
          >
            Yeni poliçe kaydet
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={unresolved || !canOperate()}
            onClick={() => void load('LINK_POLICY')}
          >
            Mevcut poliçeyi bağla
          </Button>
        </div>
      ) : (
        !context && (
          <Button
            ref={trigger}
            variant="outline"
            type="button"
            disabled={unresolved || !canOperate()}
            onClick={() => void load()}
          >
            {issueRequest ? 'Teklifi yeniden kontrol et' : 'Poliçelendir'}
          </Button>
        )
      )}
      {issueRequest && !context && !busy && (
        <Button variant="outline" onClick={closeEditor}>
          Tekliflere dön
        </Button>
      )}
      {context && (
        <RecordEditorLayout
          id={editorId}
          title={
            mode === 'CREATE_POLICY'
              ? tracking && !issueRequest
                ? 'Vade takibinden poliçe oluştur'
                : 'Tekliften poliçe oluştur'
              : mode === 'LINK_POLICY'
                ? tracking
                  ? 'Mevcut poliçeyi takibe bağla'
                  : 'Teklife mevcut poliçeyi bağla'
                : 'Poliçelendir'
          }
          titleRef={heading}
          back={
            direct && returnToList
              ? returnLabel
              : issueRequest
                ? 'Tekliflere dön'
                : 'Poliçelendirmeye dön'
          }
          onBack={exit.requestExit}
          locked={unresolved}
          context={
            <p>
              {masked ? 'Kayıt ayrıntıları gizlendi.' : (tracking?.label ?? context.customerName)}
            </p>
          }
        >
          {exit.prompt}
          {!masked && !mode && (
            <div className="customer-form-actions">
              {context.canCreate && (
                <Button disabled={unresolved} onClick={() => setMode('CREATE_POLICY')}>
                  Yeni poliçe kaydet
                </Button>
              )}
              <Button
                variant="outline"
                disabled={unresolved}
                onClick={() => setMode('LINK_POLICY')}
              >
                Mevcut poliçeyi bağla
              </Button>
            </div>
          )}
          {mode === 'CREATE_POLICY' && (
            <WonCreatePolicyForm
              task={{
                customerId: context.customerId,
                customerDisplayName: context.customerName,
                assigneeMembershipId: null,
              }}
              newBusiness={{ caseId, branchId: context.branchId, tracking: !!tracking }}
              suggestedStartDate={tracking?.startDate}
              preferredPriceRevisionId={issueRequest?.revisionId}
              onEdit={() => setModified(true)}
              disabled={busy || !!pending || refreshRequired}
              masked={masked}
              onBusy={setFormBusy}
              rejectedPrice={revision}
              onSubmit={(review) =>
                submit(review, { kind: 'CREATE_POLICY', policy: { ...review.policy } })
              }
            />
          )}
          {!masked && mode === 'LINK_POLICY' && (
            <SalesLinkPolicyForm
              tracking={!!tracking}
              context={context}
              disabled={busy || !!pending || refreshRequired}
              revision={revision}
              onCancel={closeEditor}
              onSubmit={(review) =>
                submit(review, {
                  kind: 'LINK_POLICY',
                  policyId: review.policyId,
                  expectedPolicyVersion: review.policyVersion,
                })
              }
            />
          )}
          {masked && <p>Bu takip için işlem yetkisi doğrulanamadı.</p>}
          {!pending && refreshRequired && (
            <Button variant="outline" disabled={busy} onClick={() => void load()}>
              Güncel bilgileri yükle
            </Button>
          )}
          {!pending && (mode !== 'LINK_POLICY' || masked) && (
            <Button variant="outline" disabled={unresolved} onClick={exit.requestExit}>
              Poliçelendirmeden vazgeç
            </Button>
          )}
        </RecordEditorLayout>
      )}
      {pending && (
        <Button variant="outline" disabled={busy || masked} onClick={() => void send(pending)}>
          {pending.accepted ? 'Kaydı kontrol et' : 'Tekrar dene'}
        </Button>
      )}
      {busy && <p role="status">Poliçelendirme bilgileri kontrol ediliyor…</p>}
      {error && (
        <p className="customer-error" ref={alert} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
