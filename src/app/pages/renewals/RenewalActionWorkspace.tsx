import { useCallback, useEffect, useRef, useState } from 'react';
import type { TodayTaskDto } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { RenewalOutcomesSection } from '../today-work/RenewalOutcomesSection';
import { TaskOperationsSection, type TaskOperationRisk } from '../today-work/TaskOperationsSection';
import { RenewalSalesCaseAction } from '../sales/SalesCases';
import { renewalFollowupContextFor } from '../today-work/task-queue-read-schema';

function OpenRenewalFollowup({
  task,
  read,
  canOperate,
  onRisk,
  onApplied,
}: Pick<
  React.ComponentProps<typeof TaskOperationsSection>,
  'read' | 'canOperate' | 'onRisk' | 'onApplied'
> & {
  task: TodayTaskDto;
}) {
  const [editor, setEditor] = useState<'reschedule' | 'cancel' | null>(null);
  const recordName = [task.customerDisplayName, task.policyNumber].filter(Boolean).join(' · ');
  const [editRisk, setEditRisk] = useState<TaskOperationRisk>({ dirty: false, unresolved: false });
  const dateTrigger = useRef<HTMLButtonElement>(null);
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<typeof editor>(null);
  const updateRisk = useCallback(
    (risk: TaskOperationRisk) => {
      setEditRisk((previous) =>
        previous.dirty === risk.dirty && previous.unresolved === risk.unresolved ? previous : risk,
      );
      onRisk(risk);
    },
    [onRisk],
  );
  function closeEditor() {
    restoreFocus.current = editor;
    updateRisk({ dirty: false, unresolved: false });
    setEditor(null);
  }
  useEffect(() => {
    if (!editor && restoreFocus.current) {
      (restoreFocus.current === 'reschedule' ? dateTrigger : cancelTrigger).current?.focus();
      restoreFocus.current = null;
    }
  }, [editor]);
  if (editor)
    return (
      <div className="customer-history-plan renewal-reschedule">
        <TaskOperationsSection
          recordName={recordName}
          followupOnly
          historyAction={editor}
          task={task}
          read={read}
          canOperate={canOperate}
          onRisk={updateRisk}
          onDismissPlan={closeEditor}
          onApplied={(message) => {
            closeEditor();
            onApplied(message);
          }}
        />
      </div>
    );
  return (
    <>
      <div className="renewal-followup-actions">
        <Button
          ref={dateTrigger}
          variant="outline"
          disabled={editRisk.dirty || editRisk.unresolved}
          onClick={() => {
            if (canOperate()) setEditor('reschedule');
          }}
        >
          Takip zamanını değiştir
        </Button>
        <Button
          ref={cancelTrigger}
          variant="outline"
          disabled={editRisk.dirty || editRisk.unresolved}
          onClick={() => {
            if (canOperate()) setEditor('cancel');
          }}
        >
          Takibi iptal et
        </Button>
      </div>
      <TaskOperationsSection
        recordName={recordName}
        allowCompleteOnly
        task={task}
        read={read}
        canOperate={canOperate}
        onRisk={updateRisk}
        onApplied={onApplied}
      />
    </>
  );
}

export function RenewalActionWorkspace({
  renewalId,
  showFollowup,
  directAction,
  issueRequest,
  quickLoss,
  recoverFollowup,
  lossCycleFrom,
  returnToList,
  onDismissRenewal,
  onRisk,
  canOperate,
  onApplied,
}: {
  renewalId: string;
  showFollowup: boolean;
  directAction?: 'renew' | 'lost';
  issueRequest?: { revisionId: string; n: number };
  quickLoss?: boolean;
  recoverFollowup?: () => void;
  lossCycleFrom?: string;
  returnToList?: () => void;
  onDismissRenewal: () => void;
  onRisk: (risk: TaskOperationRisk) => void;
  canOperate: () => boolean;
  onApplied: (message: string, policyId?: string) => void;
}) {
  const url = `/api/renewals/${encodeURIComponent(renewalId)}/operation-context`,
    record = useCustomerResource<TodayTaskDto | null>(url);
  const [message, setMessage] = useState(''),
    risks = useRef({
      outcome: { dirty: false, unresolved: false },
      followup: { dirty: false, unresolved: false },
      admission: { dirty: false, unresolved: false },
    });
  const outcomeRisk = useCallback(
    (r: TaskOperationRisk) => {
      risks.current.outcome = r;
      onRisk({
        dirty: r.dirty || risks.current.followup.dirty || risks.current.admission.dirty,
        unresolved:
          r.unresolved || risks.current.followup.unresolved || risks.current.admission.unresolved,
      });
    },
    [onRisk],
  );
  const followupRisk = useCallback(
    (r: TaskOperationRisk) => {
      risks.current.followup = r;
      onRisk({
        dirty: r.dirty || risks.current.outcome.dirty || risks.current.admission.dirty,
        unresolved:
          r.unresolved || risks.current.outcome.unresolved || risks.current.admission.unresolved,
      });
    },
    [onRisk],
  );
  const admissionRisk = useCallback(
    (r: TaskOperationRisk) => {
      risks.current.admission = r;
      onRisk({
        dirty: risks.current.outcome.dirty || risks.current.followup.dirty || r.dirty,
        unresolved:
          risks.current.outcome.unresolved || risks.current.followup.unresolved || r.unresolved,
      });
    },
    [onRisk],
  );
  const task = record.data?.renewalId === renewalId ? record.data : null;
  const planUrl = url + '?plan=true';
  const planning = useCustomerResource<TodayTaskDto | null>(
    record.data === null && !record.error ? planUrl : null,
  );
  const previousTask = planning.data?.renewalId === renewalId ? planning.data : null;
  const outcomeTask = task ?? (directAction === 'renew' ? previousTask : null);
  const applied = (m: string, policyId?: string) => {
    risks.current = {
      outcome: { dirty: false, unresolved: false },
      followup: { dirty: false, unresolved: false },
      admission: { dirty: false, unresolved: false },
    };
    onRisk({ dirty: false, unresolved: false });
    setMessage(policyId ? '' : m);
    record.reload();
    onApplied(m, policyId);
  };
  return (
    <section aria-label={showFollowup ? 'Takip işlemleri' : 'Sonuç'}>
      {message && <p role="status">{message}</p>}
      {record.loading && <p role="status">İşlem bilgileri yükleniyor…</p>}
      {record.error && (
        <div role="alert">
          <p>Bu yenilemenin takip bilgisi alınamadı.</p>
          <Button variant="outline" onClick={record.reload}>
            İşlem erişimini tekrar kontrol et
          </Button>
        </div>
      )}
      {planning.loading && directAction && <p role="status">Yenileme bilgileri yükleniyor…</p>}
      {!record.loading &&
        !record.error &&
        !task &&
        !planning.loading &&
        !outcomeTask &&
        (!previousTask || !showFollowup) && (
          <p role="status">
            {directAction === 'renew'
              ? 'Bu poliçenin yenileme bilgisi doğrulanamadı. Takip bölümünden kaydı kontrol edin.'
              : directAction === 'lost'
                ? 'Bu yenilemede açık takip yok. Takip bölümünden yeni takip planlayabilirsiniz.'
                : 'Açık takip bulunmuyor.'}
          </p>
        )}
      {recoverFollowup &&
        !record.loading &&
        !record.error &&
        !task &&
        !planning.loading &&
        !outcomeTask && (
          <Button type="button" variant="outline" onClick={recoverFollowup}>
            Takip bilgilerini kontrol et
          </Button>
        )}
      {planning.error && (
        <Button variant="outline" onClick={planning.reload}>
          Takip planını kontrol et
        </Button>
      )}
      {previousTask && !task && (
        <div hidden={!showFollowup}>
          <TaskOperationsSection
            key={'plan:' + previousTask.taskId}
            followupOnly
            planOnly
            planningReasons
            recordName={[previousTask.customerDisplayName, previousTask.policyNumber]
              .filter(Boolean)
              .join(' · ')}
            task={previousTask}
            read={async (signal, plannedTaskId) => {
              const fresh = await readCustomerResource<TodayTaskDto | null>(
                plannedTaskId ? url : planUrl,
                signal,
              );
              return {
                current:
                  fresh?.taskId === (plannedTaskId ?? previousTask.taskId) ? fresh : undefined,
                apply: record.reload,
              };
            }}
            canOperate={canOperate}
            onRisk={followupRisk}
            onApplied={(message) => applied(message)}
          />
        </div>
      )}
      {outcomeTask && (
        <div key={outcomeTask.taskId}>
          <div hidden={showFollowup}>
            <RenewalOutcomesSection
              quickLoss={quickLoss}
              cycleEnabled
              directAction={directAction}
              issueRequest={issueRequest}
              lossCycleFrom={lossCycleFrom}
              completedFollowup={!task}
              returnToList={returnToList}
              onDismissRenewal={onDismissRenewal}
              task={outcomeTask}
              read={async (signal) => {
                const fresh = await readCustomerResource<TodayTaskDto | null>(
                  task ? url : planUrl,
                  signal,
                );
                return {
                  current: fresh?.taskId === outcomeTask.taskId ? fresh : undefined,
                  apply: record.reload,
                };
              }}
              canOperate={() =>
                canOperate() &&
                !risks.current.followup.dirty &&
                !risks.current.followup.unresolved &&
                !risks.current.admission.unresolved
              }
              onRisk={outcomeRisk}
              onApplied={applied}
            />
            {task && !directAction && (
              <RenewalSalesCaseAction
                task={task}
                canOperate={() =>
                  canOperate() &&
                  !risks.current.outcome.dirty &&
                  !risks.current.outcome.unresolved &&
                  !risks.current.followup.dirty &&
                  !risks.current.followup.unresolved
                }
                onRisk={admissionRisk}
              />
            )}
          </div>
          {task && (
            <div hidden={!showFollowup}>
              <OpenRenewalFollowup
                task={task}
                read={async (signal, resultTaskId) => {
                  const fresh = await readCustomerResource<TodayTaskDto | null>(url, signal);
                  const context = renewalFollowupContextFor(renewalId).parse(fresh);
                  return {
                    current: fresh?.taskId === (resultTaskId ?? task.taskId) ? fresh : undefined,
                    cancellationContext: { openTaskId: context?.taskId ?? null },
                    apply: record.reload,
                  };
                }}
                canOperate={() =>
                  canOperate() &&
                  !risks.current.outcome.dirty &&
                  !risks.current.outcome.unresolved &&
                  !risks.current.admission.unresolved
                }
                onRisk={followupRisk}
                onApplied={(message) => applied(message)}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
