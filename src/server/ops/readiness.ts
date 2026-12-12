import type { Hono } from 'hono';
import journal from '../../../db/migrations/meta/_journal.json';
import type { AppDependencies, Env } from '../index';
import { createAuthorizationEvaluator } from '../auth/authorization';
import { createApplicationIdentityResolver, IdentityResolutionError } from '../auth/identity';
import { SessionVerificationError } from '../auth/errors';
import { createLocalSessionVerifier, parseLocalSessionConfig } from '../auth/session';
import { dailyBackupReadiness, type Decision } from '../backup-monitor/evidence';
import { readPublishedBackupObservation } from '../backup-monitor/status-reader';
import { RENEWAL_GENERATION_TOUR_RESERVE } from '../renewals/generation';
import { readWriteBudget } from '../write-budget';

// D1 applied both 0042 files, while Drizzle recorded only shared_customer_visibility.
// Existing D1 and a new installation differ solely in the order of this pair.
const expectedMigrations = journal.entries.flatMap(({ tag }) =>
  tag === '0042_shared_customer_visibility'
    ? [tag + '.sql', '0042_renewal_internal_note.sql']
    : [tag + '.sql'],
);
const freshMigrations = [...expectedMigrations].sort();
function matchesHistory(rows: { name: string }[]) {
  return (
    rows.length === expectedMigrations.length &&
    [expectedMigrations, freshMigrations].some((history) =>
      rows.every((row, index) => row.name === history[index]),
    )
  );
}
export const OPS_READINESS_PATH = '/api/ops/readiness';

async function readDocumentWork(db: D1Database, agencyId: string) {
  return db
    .prepare(
      `WITH agency(id) AS (VALUES (?)), clock(now, cutoff) AS (
       SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')
     ) SELECT
       COALESCE(MAX(j.status IN ('QUEUED','RETRY_WAIT','RUNNING')),0) AS pending,
       COALESCE(MAX(j.status='DEAD'
         OR (j.status IN ('QUEUED','RETRY_WAIT') AND j.available_at<clock.cutoff)
         OR (j.status='RUNNING' AND j.lease_expires_at<=clock.now)),0) AS attention,
       (SELECT MAX(r.completed_at) FROM background_job_runs r
        JOIN background_jobs done ON done.agency_id=r.agency_id AND done.id=r.job_id
        WHERE r.agency_id=(SELECT id FROM agency) AND r.status='SUCCEEDED'
          AND done.job_type IN ('DOCUMENT_BACKUP','DOCUMENT_RECONCILE')) AS latest
     FROM background_jobs j CROSS JOIN clock
     WHERE j.agency_id=(SELECT id FROM agency) AND j.job_type IN ('DOCUMENT_BACKUP','DOCUMENT_RECONCILE')`,
    )
    .bind(agencyId)
    .first<{ pending: 0 | 1; attention: 0 | 1; latest: string | null }>();
}

async function probe<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => read(controller.signal)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('READINESS_DEADLINE'));
          controller.abort();
        }, 2500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function registerOpsReadiness(app: Hono<{ Bindings: Env }>, deps: AppDependencies) {
  app.get(OPS_READINESS_PATH, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const db = c.env.DB;
    const fail = (status: 401 | 403 | 503, code: string) =>
      c.json({ success: false, error: { code } }, status);
    if (!db) return fail(503, 'SERVICE_UNAVAILABLE');
    let actor;
    try {
      const config = parseLocalSessionConfig(c.env);
      const principal = await (
        deps.createSessionVerifier?.(config) ?? createLocalSessionVerifier({ config })
      ).verify(c.req.raw);
      actor = await (deps.createResolver?.(db) ?? createApplicationIdentityResolver(db)).resolve(
        principal,
      );
    } catch (error) {
      if (error instanceof SessionVerificationError && error.code !== 'CONFIGURATION_ERROR')
        return fail(401, 'UNAUTHORIZED');
      if (
        error instanceof IdentityResolutionError &&
        !['DATABASE_ERROR', 'CORRUPT_IDENTITY_DATA', 'CORRUPT_MEMBERSHIP_DATA'].includes(error.code)
      )
        return fail(403, 'FORBIDDEN');
      return fail(503, 'SERVICE_UNAVAILABLE');
    }
    const owners = actor.memberships.filter((m) => m.type === 'OWNER');
    if (owners.length !== 1) return fail(403, 'FORBIDDEN');
    const agencyId = owners[0]!.agencyId;
    try {
      const access = await createAuthorizationEvaluator({ db }).authorize({
        context: actor,
        permissionCode: 'audit.read',
        agencyId,
      });
      if (access.code === 'DATABASE_ERROR') return fail(503, 'SERVICE_UNAVAILABLE');
      if (access.decision !== 'ALLOW') return fail(403, 'FORBIDDEN');
    } catch {
      return fail(503, 'SERVICE_UNAVAILABLE');
    }

    const documentAccessEnabled = c.env.DOCUMENTS_ENABLED === 'true';
    const documentWorkerEnabled = c.env.DOCUMENT_JOBS_ENABLED === 'true';
    const documentScheduleEnabled = c.env.DOCUMENT_CRON_ENABLED === 'true';
    const reads = await Promise.allSettled([
      probe(() => db.prepare('SELECT 1 AS ready').first<number>('ready')),
      probe(() =>
        db
          .prepare('SELECT name FROM d1_migrations ORDER BY id LIMIT ?')
          .bind(expectedMigrations.length + 1)
          .all<{ name: string }>(),
      ),
      probe(() =>
        db
          .prepare(
            `SELECT continuation_json IS NOT NULL AS pending, last_successful_local_date
             FROM renewal_generation_cursors WHERE agency_id=?`,
          )
          .bind(agencyId)
          .first<{ pending: number; last_successful_local_date: string | null }>(),
      ),
      probe((signal) =>
        deps.readBackupObservation
          ? deps.readBackupObservation(signal)
          : readPublishedBackupObservation(c.env.OPS_BACKUP_STATUS),
      ),
      probe(async () =>
        documentWorkerEnabled || documentScheduleEnabled ? readDocumentWork(db, agencyId) : null,
      ),
      probe(() => readWriteBudget(db, new Date())),
    ] as const);
    const now = Date.now();
    const [dbRead, schemaRead, renewalRead, backupRead, documentRead, budgetRead] = reads;
    // Y4: Arka plan bütçesi hazır olma kararına girmez; dolması yalnız işin ertesi güne kaymasıdır.
    const budget = budgetRead.status === 'fulfilled' ? budgetRead.value : null;
    const writeBudget = budget
      ? {
          status:
            budget.remaining < RENEWAL_GENERATION_TOUR_RESERVE
              ? ('EXHAUSTED' as const)
              : budget.remaining < budget.cap / 10
                ? ('LOW' as const)
                : ('OK' as const),
          used: budget.used,
          cap: budget.cap,
          remaining: budget.remaining,
          renewalGeneration: budget.bySource.RENEWAL_GENERATION,
          import: budget.bySource.IMPORT,
          resetsAt: budget.resetsAt,
        }
      : { status: 'UNKNOWN' as const };
    const database = dbRead.status === 'fulfilled' && dbRead.value === 1 ? 'OK' : 'UNKNOWN';
    const schema =
      schemaRead.status === 'rejected'
        ? 'UNKNOWN'
        : matchesHistory(schemaRead.value.results)
          ? 'OK'
          : 'MISMATCH';
    const renewals =
      renewalRead.status === 'rejected'
        ? 'UNKNOWN'
        : renewalRead.value?.pending === 1
          ? 'PENDING'
          : 'IDLE';
    const renewalLastCompletedDate =
      renewalRead.status === 'fulfilled'
        ? (renewalRead.value?.last_successful_local_date ?? null)
        : null;
    const evidence: Decision | null = backupRead.status === 'fulfilled' ? backupRead.value : null;
    const { status: backup, nextScheduledAt } = dailyBackupReadiness(evidence, now);
    const exportAt = evidence?.exportAt;
    const backupAgeMinutes =
      backup !== 'UNKNOWN' &&
      exportAt !== undefined &&
      Number.isSafeInteger(exportAt) &&
      exportAt >= 0 &&
      exportAt <= now
        ? Math.floor((now - exportAt) / 60_000)
        : null;
    const documentWork = documentRead.status === 'fulfilled' ? documentRead.value : null;
    const documentJobs =
      !documentWorkerEnabled && !documentScheduleEnabled
        ? 'INACTIVE'
        : !documentWork
          ? 'UNKNOWN'
          : documentWork.attention
            ? 'ATTENTION'
            : documentWork.pending
              ? 'PENDING'
              : 'IDLE';
    const ready =
      database === 'OK' &&
      schema === 'OK' &&
      renewals !== 'UNKNOWN' &&
      (backup === 'OK' || backup === 'PENDING') &&
      documentJobs !== 'UNKNOWN' &&
      documentJobs !== 'ATTENTION';
    return c.json(
      {
        success: ready,
        data: {
          database,
          schema,
          renewals,
          renewalLastCompletedDate,
          backup,
          backupAgeMinutes,
          backupNextScheduledAt: new Date(nextScheduledAt).toISOString(),
          backupCompletedAt:
            backup !== 'UNKNOWN' && evidence?.completeAt !== undefined
              ? new Date(evidence.completeAt).toISOString()
              : null,
          backupObservationConfigured: !!c.env.OPS_BACKUP_STATUS,
          backupEvidenceMismatch: evidence?.reason === 'EVIDENCE_INCOHERENT',
          documentJobs,
          documentAccessEnabled,
          documentWorkerEnabled,
          documentScheduleEnabled,
          documentLastSuccessAt: documentWork?.latest ?? null,
          writeBudget,
          checkedAt: new Date(now).toISOString(),
        },
      },
      ready ? 200 : 503,
    );
  });
}
