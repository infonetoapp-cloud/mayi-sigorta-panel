import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { runBackup, type BackupEnv } from './core';
import { BackupFailure, safeFailure } from './provider';
import { BACKUP_CRONS, scheduledBackup } from './scheduler';
import { readCapacity } from './capacity';
import { validateBackupEvidence } from '../backup-monitor/evidence';
import { GZIP_SQL_FILE } from './format';
import { openBackupTrace, traceError, withinTraceDeadline } from './trace';

const cronOperations = ['primary', 'retry', 'check'] as const;
const istanbulOffset = 3 * 60 * 60 * 1_000;
const workflowStatuses = new Set([
  'queued',
  'running',
  'paused',
  'errored',
  'terminated',
  'complete',
  'waiting',
  'waitingForPause',
  'unknown',
]);

async function readWorkflowStatus(workflow: Workflow, id: string) {
  const status = await withinTraceDeadline(async () => {
    const instance = await workflow.get(id);
    if (instance.id !== id) return;
    return (await instance.status()).status;
  });
  return status && workflowStatuses.has(status) ? status : 'unavailable';
}

function cronTrace(controller: ScheduledController, recovery: R2Bucket) {
  const operation = cronOperations[BACKUP_CRONS.findIndex((cron) => cron === controller.cron)];
  if (!operation) return;
  const eventTime = new Date(controller.scheduledTime);
  const scheduledAt = Number.isFinite(eventTime.getTime()) ? eventTime.toISOString() : null;
  const date = new Date((scheduledAt ? eventTime.getTime() : Date.now()) + istanbulOffset)
    .toISOString()
    .slice(0, 10);
  const write = openBackupTrace(recovery, 'd1-backup-daily-' + date, 'cron/' + operation);
  return { write, scheduledAt };
}

export class D1BackupWorkflow extends WorkflowEntrypoint<BackupEnv> {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep) {
    if (
      event.payload &&
      typeof event.payload === 'object' &&
      'mode' in event.payload &&
      event.payload.mode === 'transport-diagnostic'
    ) {
      throw new Error('BACKUP_DIAGNOSTIC_DISABLED');
    }
    const workflowTrace = openBackupTrace(this.env?.RECOVERY, event.instanceId, 'workflow/run');
    if (workflowTrace) {
      await step
        .do('record-backup-workflow-start', async () => {
          await workflowTrace('started');
          return null;
        })
        .catch(() => {
          console.warn({ event: 'MAYI_D1_BACKUP_TRACE_STEP_FAILED', dailyId: event.instanceId });
        });
    }
    return runBackup(
      this.env,
      {
        do: (name, callback) =>
          step.do(
            name,
            {
              retries: {
                limit: name === 'start-export-once' || name === 'poll-download-store-sql' ? 0 : 1,
                delay: '1 second',
                backoff: 'constant',
              },
              timeout: '5 minutes',
            },
            async () => {
              const trace = openBackupTrace(
                this.env?.RECOVERY,
                event.instanceId,
                'workflow/' + name,
              );
              await trace?.('started');
              try {
                const value = await callback();
                await trace?.('succeeded');
                if (name === 'write-verify-COMPLETE-last') {
                  const result = value as Awaited<ReturnType<typeof runBackup>>;
                  console.info({
                    event: 'MAYI_D1_BACKUP_COMPLETE',
                    generationId: result.generation,
                    instanceId: event.instanceId,
                    completedAt: new Date().toISOString(),
                    sqlBytes: result.sqlSize,
                    capacityWarning: result.capacityWarning,
                    utilizationPct: result.utilizationPct,
                    totalMs: result.totalMs,
                  });
                }
                return value;
              } catch (error) {
                await trace?.('failed', { error: traceError(error) });
                if (error instanceof BackupFailure) throw error;
                throw safeFailure('workflow-step', 'local-failure');
              }
            },
          ),
      },
      event.payload &&
        typeof event.payload === 'object' &&
        'scheduledAt' in event.payload &&
        typeof event.payload.scheduledAt === 'string'
        ? event.payload.scheduledAt
        : new Date(event.timestamp).toISOString(),
      event.instanceId,
      undefined,
      'gzip',
      workflowTrace
        ? async (phase) => {
            const trace = openBackupTrace(this.env.RECOVERY, event.instanceId, 'workflow/' + phase);
            await trace?.('started');
          }
        : undefined,
    );
  }
}
// No fetch handler. No route/workers.dev/previews; only private Workflow management and schedule.
export default {
  async scheduled(controller: ScheduledController, env: BackupEnv & { BACKUP_WORKFLOW: Workflow }) {
    const check = controller.cron === '0 23 * * *';
    let size: number | null = null;
    let phase = check ? 'find-completion-marker' : 'schedule-workflow';
    const trace = cronTrace(controller, env.RECOVERY);
    await trace?.write?.('started', { scheduledAt: trace.scheduledAt });
    try {
      const result = await scheduledBackup(
        controller.scheduledTime,
        controller.cron,
        env.BACKUP_WORKFLOW,
        env.RECOVERY,
      );
      if (check && result.outcome === 'COMPLETE') {
        phase = 'verify-backup';
        const prefix = result.sqlPrefix!;
        const [sql, manifest, complete] = await Promise.all([
          env.RECOVERY.head(prefix + GZIP_SQL_FILE),
          env.RECOVERY.get(prefix + 'manifest.json'),
          env.RECOVERY.get(prefix + 'COMPLETE.json'),
        ]);
        if (!sql || !manifest || !complete || manifest.size > 8192 || complete.size > 8192)
          throw safeFailure('storage-verify', 'verification-failed');
        const evidence = validateBackupEvidence(
          {
            sql,
            manifestHead: manifest,
            completeHead: complete,
            manifest: await manifest.json(),
            complete: await complete.json(),
          },
          Date.now(),
        );
        if (evidence.status === 'QUERY_OR_PROVIDER_FAILURE')
          throw safeFailure('storage-verify', 'verification-failed');
        size = sql.size;
      }
      if (check && result.outcome === 'MISSING') {
        console.warn({ event: 'MAYI_D1_DAILY_BACKUP_MISSING', generationId: result.id });
        const [primary, retry] = await Promise.all([
          readWorkflowStatus(env.BACKUP_WORKFLOW, result.id),
          readWorkflowStatus(env.BACKUP_WORKFLOW, result.id + '-retry'),
        ]);
        await trace?.write?.('succeeded', {
          outcome: result.outcome,
          workflows: { primary, retry },
        });
      } else {
        await trace?.write?.('succeeded', { outcome: result.outcome });
      }
    } catch (error) {
      console.warn({ event: 'MAYI_D1_DAILY_BACKUP_CHECK_FAILED', cron: controller.cron });
      await trace?.write?.('failed', { phase, error: traceError(error) });
      if (!check) throw error;
    }
    if (check) {
      try {
        const capacity = await readCapacity(env, size);
        const signal = { event: 'MAYI_R2_CAPACITY', ...capacity };
        if (capacity.warning) console.warn({ ...signal, event: 'MAYI_R2_CAPACITY_WARNING' });
        else console.info(signal);
      } catch {
        console.warn({ event: 'MAYI_R2_CAPACITY_UNAVAILABLE' });
      }
    }
  },
};
