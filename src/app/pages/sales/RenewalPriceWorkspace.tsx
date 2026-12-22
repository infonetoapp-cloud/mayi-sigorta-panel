import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { SalesPricesSection, type PriceRisk } from './SalesPricesSection';
import { RenewalOfferTable } from './RenewalOfferTable';
import type { SalesPriceRevision } from '../../../shared/sales-prices';
import { SalesWriteError, verifySalesCommand, type SalesAttempt } from './sales-write';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { Button } from '../../components/ui/button';

const caseSchema = z.object({
  id: z.string().min(1),
  customerId: z.string().min(1),
  context: z.literal('RENEWAL'),
  renewalId: z.string().min(1),
  version: z.number().int().positive().safe(),
});
const casesSchema = z.object({ items: z.array(caseSchema).max(1) });
const taskSchema = z
  .object({
    customerId: z.string().min(1),
    renewalId: z.string().min(1),
    taskId: z.string().min(1),
    renewalVersion: z.number().int().positive().safe(),
    taskVersion: z.number().int().positive().safe(),
    dueAt: z.iso.datetime({ offset: true }),
    needsReassignment: z.boolean().optional(),
  })
  .nullable();
const clean: PriceRisk = { dirty: false, unresolved: false };

export function RenewalPriceWorkspace({
  renewalId,
  customerId,
  selectedTaskId,
  active,
  canOperate,
  onRisk,
  onContinue,
  onIssue,
  readOnly = false,
}: {
  renewalId: string;
  customerId: string;
  selectedTaskId?: string;
  active: boolean;
  canOperate: () => boolean;
  onRisk: (risk: PriceRisk) => void;
  onContinue?: () => void;
  /** Opens the policy step with the price the customer chose. */
  onIssue?: (price: SalesPriceRevision) => void;
  readOnly?: boolean;
}) {
  const [visited, setVisited] = useState(active),
    [detailsOpen, setDetailsOpen] = useState(false),
    [savedOnce, setSavedOnce] = useState(false),
    [savedCaseId, setSavedCaseId] = useState<string>(),
    [quickRisk, setQuickRisk] = useState(clean),
    [historyRisk, setHistoryRisk] = useState(clean),
    [historyVersion, setHistoryVersion] = useState(0);
  const admission = useRef<{ command: SalesAttempt; dueAt: string } | null>(null);
  const root = `/api/sales-cases?renewalId=${encodeURIComponent(renewalId)}&result=ALL&limit=1`;
  const cases = useCustomerResource(active || visited ? root : null, casesSchema);
  const listError = cases.error || cases.data?.items.some((item) => !matches(item));
  const caseId = cases.data?.items.find(matches)?.id ?? savedCaseId;
  const caseUrl = caseId ? `/api/sales-cases/${encodeURIComponent(caseId)}` : null;
  const detail = useCustomerResource(caseUrl, caseSchema);
  const detailError =
    detail.error || (detail.data && (!matches(detail.data) || detail.data.id !== caseId));
  const needsCase = !caseId && !!cases.data && !listError && !readOnly;
  const contextUrl = `/api/renewals/${encodeURIComponent(renewalId)}/operation-context`;
  const context = useCustomerResource(needsCase ? contextUrl : null, taskSchema);
  const task = context.data;
  const canStart = !!task && matchesTask(task);
  const canEdit = !!caseId && !detailError;
  const dirty = quickRisk.dirty || historyRisk.dirty;
  const unresolved = quickRisk.unresolved || historyRisk.unresolved;
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  useEffect(() => onRisk({ dirty, unresolved }), [dirty, unresolved, onRisk]);

  function matches(item: Pick<z.infer<typeof caseSchema>, 'renewalId' | 'customerId'>) {
    return item.renewalId === renewalId && item.customerId === customerId;
  }
  function matchesTask(task: NonNullable<z.infer<typeof taskSchema>>) {
    return (
      matches(task) &&
      (!selectedTaskId || task.taskId === selectedTaskId) &&
      !task.needsReassignment
    );
  }
  async function resolveCase() {
    const loadCase = async (id: string) => {
      const fresh = await readCustomerResource(
        `/api/sales-cases/${encodeURIComponent(id)}`,
        undefined,
        caseSchema,
      );
      if (fresh.id !== id || !matches(fresh))
        throw new SalesWriteError(
          400,
          'CASE_MISMATCH',
          'Teklif için yenileme kaydı doğrulanamadı.',
        );
      return fresh;
    };
    if (caseId) return loadCase(caseId);

    let attempt = admission.current;
    if (!attempt) {
      const latest = await readCustomerResource(root, undefined, casesSchema);
      const existing = latest.items[0];
      if (existing) return loadCase(existing.id);

      const current = await readCustomerResource(contextUrl, undefined, taskSchema);
      if (!current || !matchesTask(current))
        throw new SalesWriteError(
          400,
          'TASK_UNAVAILABLE',
          'Teklif kaydı için bu yenilemenin açık takibine erişim gerekiyor.',
        );
      attempt = {
        command: {
          url: `/api/customers/${encodeURIComponent(customerId)}/sales-cases`,
          body: JSON.stringify({
            context: 'RENEWAL',
            renewalId,
            expectedVersion: current.renewalVersion,
            expectedPrimaryTaskId: current.taskId,
            expectedPrimaryTaskVersion: current.taskVersion,
          }),
          key: crypto.randomUUID(),
        },
        dueAt: current.dueAt,
      };
      admission.current = attempt;
    }

    try {
      const frozen = attempt;
      const result = await verifySalesCommand(frozen.command, (command) => {
        admission.current = { ...frozen, command };
      });
      if (result.dueAt !== frozen.dueAt) throw new Error('Yenileme takibi doğrulanamadı.');
      const fresh = await loadCase(result.caseId);
      admission.current = null;
      return fresh;
    } catch (error) {
      if (error instanceof SalesWriteError && error.definitive) admission.current = null;
      throw error;
    }
  }

  if (!visited && !active) return null;
  return (
    <section aria-label="Yenileme teklif kaydı" className="renewal-offer-workspace">
      {cases.loading && <p role="status">Teklif kayıtları yükleniyor…</p>}
      {listError && (
        <div role="alert">
          <p>Teklif kayıtları yüklenemedi.</p>
          <Button variant="outline" onClick={cases.reload}>
            Yeniden yükle
          </Button>
        </div>
      )}
      {needsCase && context.loading && <p role="status">Teklif kaydı hazırlanıyor…</p>}
      {needsCase && !context.loading && !canStart && (
        <p>Teklif kaydı için yenilemenin açık takibine erişim gerekiyor.</p>
      )}
      {!caseId && cases.data && !listError && readOnly && (
        <p>Bu yenilemeye ait teklif kaydı yok.</p>
      )}
      {caseId && detail.loading && <p role="status">Kayıtlı teklifler yükleniyor…</p>}
      {detailError && (
        <div role="alert">
          <p>Kayıtlı teklifler okunamadı.</p>
          <Button variant="outline" onClick={detail.reload}>
            Kayıtları yeniden yükle
          </Button>
        </div>
      )}
      {cases.data && !listError && (!readOnly || caseId) && (
        <RenewalOfferTable
          caseId={caseId}
          refreshKey={historyVersion}
          readOnly={readOnly}
          enabled={!readOnly && (canStart || canEdit)}
          canOperate={() => canOperate() && !historyRisk.dirty && !historyRisk.unresolved}
          resolveCase={resolveCase}
          onRisk={setQuickRisk}
          onIssue={onIssue}
          onSaved={(id) => {
            setSavedCaseId(id);
            setSavedOnce(true);
            setHistoryVersion((previous) => previous + 1);
            detail.reload();
          }}
        />
      )}
      {savedOnce && onContinue && !readOnly && (
        <Button variant="outline" onClick={onContinue}>
          Sonuca geç
        </Button>
      )}
      {caseId && !detailError && (
        <details
          className="renewal-offer-details"
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary>{readOnly ? 'Fiyat geçmişi' : 'Fiyat geçmişi ve ayrıntılı kayıt'}</summary>
          {/* Terms, offered period, revision history and the full share/accept record. */}
          {detailsOpen && (historyVersion === 0 || detail.data) && (
            <SalesPricesSection
              key={`${caseId}:${historyVersion}`}
              caseId={caseId}
              caseVersion={detail.data?.version ?? null}
              canOperate={() =>
                !readOnly && canOperate() && !quickRisk.dirty && !quickRisk.unresolved
              }
              onChanged={() => {
                detail.reload();
                setHistoryVersion((previous) => previous + 1);
              }}
              onRisk={setHistoryRisk}
              renewalHistory
              historyOnly={readOnly}
              guardNavigation={false}
            />
          )}
        </details>
      )}
    </section>
  );
}
