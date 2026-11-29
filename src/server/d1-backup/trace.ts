import { BackupFailure } from './provider';

type TraceState = 'started' | 'succeeded' | 'failed';
type TraceError = {
  stage: string;
  classification: string;
  httpStatus?: number | null;
};
type TraceDetails = {
  scheduledAt?: string | null;
  outcome?: string;
  phase?: string;
  error?: TraceError;
  workflows?: { primary: string; retry: string };
};

const deadlineMs = 1_500;
const dailyIdPattern = /^d1-backup-daily-(\d{4}-\d{2}-\d{2})(?:-retry)?$/u;
const tracePrefix = 'diagnostics/mayisigorta-d1-backup';

export function traceError(error: unknown): TraceError {
  return error instanceof BackupFailure
    ? {
        stage: error.diagnostic.stage,
        classification: error.diagnostic.classification,
        httpStatus: error.diagnostic.httpStatus,
      }
    : { stage: 'unknown', classification: 'local-failure' };
}

export async function withinTraceDeadline<T>(operation: () => Promise<T>): Promise<T | undefined> {
  let cancelDeadline = () => {};
  try {
    return await Promise.race([
      operation(),
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(resolve, deadlineMs);
        cancelDeadline = () => clearTimeout(timer);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    cancelDeadline();
  }
}

export function openBackupTrace(
  recovery: Pick<R2Bucket, 'put'> | undefined,
  dailyId: string,
  operation: string,
) {
  const date = dailyIdPattern.exec(dailyId)?.[1];
  if (!recovery || !date || !/^(?:cron|workflow)\/[a-z0-9-]+$/u.test(operation)) return;
  const startedAt = new Date().toISOString();
  const attempt = startedAt.replaceAll(':', '-') + '-' + crypto.randomUUID();
  const prefix = `${tracePrefix}/${date}/${dailyId}/${operation}/${attempt}`;

  return async (state: TraceState, details: TraceDetails = {}) => {
    const event = {
      version: 1,
      dailyId,
      operation,
      attempt,
      state,
      recordedAt: new Date().toISOString(),
      ...details,
    };
    const saved = await withinTraceDeadline(() =>
      recovery.put(`${prefix}/${state}.json`, JSON.stringify(event), {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'application/json', cacheControl: 'private, no-store' },
      }),
    );
    if (saved == null)
      console.warn({ event: 'MAYI_D1_BACKUP_TRACE_WRITE_FAILED', dailyId, operation, state });
  };
}
