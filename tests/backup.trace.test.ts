// @vitest-environment node
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { generationPrefix, runBackup } from '../src/server/d1-backup/core';
import { safeFailure } from '../src/server/d1-backup/provider';
import worker, { D1BackupWorkflow } from '../src/server/d1-backup/worker';
import { BACKUP_CRON } from '../src/server/d1-backup/scheduler';

vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {} }));
vi.mock(import('../src/server/d1-backup/core'), async (original) => ({
  ...(await original()),
  runBackup: vi.fn(),
}));
vi.mock('../src/server/d1-backup/capacity', () => ({ readCapacity: () => ({ warning: false }) }));

const prefix = 'diagnostics/mayisigorta-d1-backup/';
let runtime: Miniflare;
let recovery: R2Bucket;

beforeAll(async () => {
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response(null); } }',
      compatibilityDate: '2026-09-01',
      r2Buckets: ['RECOVERY'],
    }),
  );
  recovery = (await runtime.getR2Bucket('RECOVERY')) as unknown as R2Bucket;
});

afterAll(async () => runtime?.dispose());

async function records(date: string) {
  const list = await recovery.list({ prefix: prefix + date + '/' });
  return Promise.all(
    list.objects.map(async ({ key }) => ({
      key,
      record: await (await recovery.get(key))?.json(),
    })),
  );
}

function env(bucket = recovery) {
  const workflow = {
    create: vi.fn(async ({ id }: { id: string }) => ({ id })),
    get: vi.fn(async (id: string) => ({
      id,
      status: async () => ({ status: 'unknown' }),
    })),
  };
  return {
    RECOVERY: bucket,
    BACKUP_WORKFLOW: workflow as unknown as Workflow,
    CLOUDFLARE_EMAIL: 'synthetic@example.invalid',
    CLOUDFLARE_API_KEY: 'synthetic-token',
  };
}

function cron(day: string, hour: 21 | 22 | 23) {
  return {
    // O5: tek ifade; aşamayı zamanlanmış saat belirler.
    cron: BACKUP_CRON,
    scheduledTime: Date.parse(`${day}T${hour}:00:12Z`),
  } as ScheduledController;
}

it('records main, retry and a missing check with both Workflow statuses', async () => {
  const e = env();
  for (const hour of [21, 22, 23] as const) await worker.scheduled(cron('2026-11-24', hour), e);
  const evidence = await records('2026-11-25');
  expect(evidence).toHaveLength(6);
  expect(evidence.map(({ record }) => record)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'cron/primary',
        state: 'started',
        scheduledAt: '2026-11-24T21:00:12.000Z',
      }),
      expect.objectContaining({ operation: 'cron/retry', state: 'succeeded', outcome: 'PRIMARY' }),
      expect.objectContaining({
        operation: 'cron/check',
        state: 'succeeded',
        outcome: 'MISSING',
        workflows: { primary: 'unknown', retry: 'unknown' },
      }),
    ]),
  );
  expect(e.BACKUP_WORKFLOW.get).toHaveBeenCalledWith('d1-backup-daily-2026-11-25-retry');
  expect(evidence.every(({ key }) => !key.startsWith('d1/'))).toBe(true);
});

it('records a check error separately from a missing backup, with a sanitized reason', async () => {
  const brokenCheck = {
    put: recovery.put.bind(recovery),
    head: vi.fn().mockRejectedValue(new Error('must-not-persist')),
  } as unknown as R2Bucket;
  await worker.scheduled(cron('2026-11-25', 23), env(brokenCheck));
  const evidence = await records('2026-11-26');
  expect(evidence.map(({ record }) => record)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ operation: 'cron/check', state: 'started' }),
      expect.objectContaining({
        operation: 'cron/check',
        state: 'failed',
        phase: 'find-completion-marker',
        error: { stage: 'unknown', classification: 'local-failure' },
      }),
    ]),
  );
  expect(JSON.stringify(evidence)).not.toContain('must-not-persist');
});

it('records failed verification of a marker as a failed check', async () => {
  const id = 'd1-backup-daily-2026-11-27';
  await recovery.put(generationPrefix('2026-11-26T21:00:00.000Z', id) + 'COMPLETE.json', '{}');
  await worker.scheduled(cron('2026-11-26', 23), env());
  expect((await records('2026-11-27')).map(({ record }) => record)).toContainEqual(
    expect.objectContaining({
      operation: 'cron/check',
      state: 'failed',
      phase: 'verify-backup',
      error: expect.objectContaining({ stage: 'storage-verify' }),
    }),
  );
});

it('leaves the active substep readable while it is blocked and records its failure', async () => {
  const date = '2026-11-28';
  const workflow = new D1BackupWorkflow(null as never, env());
  Object.assign(workflow, { env: env() });
  let markDownloadStarted = () => {};
  let releaseDownload = () => {};
  const downloadStarted = new Promise<void>((resolve) => {
    markDownloadStarted = resolve;
  });
  const downloadReleased = new Promise<void>((resolve) => {
    releaseDownload = resolve;
  });
  vi.mocked(runBackup).mockImplementationOnce(
    async (_env, steps, _time, _id, _runtime, _encoding, progress) =>
      steps.do('poll-download-store-sql', async () => {
        await progress?.('export-d1');
        await progress?.('download-and-compress');
        markDownloadStarted();
        await downloadReleased;
        throw safeFailure('download', 'http-error', 1, 0, 503);
      }),
  );
  const run = workflow.run(
    { payload: {}, instanceId: 'd1-backup-daily-' + date, timestamp: new Date() } as never,
    {
      do: async (_name: string, options: unknown, callback?: () => Promise<unknown>) =>
        (callback ?? (options as () => Promise<unknown>))(),
    } as never,
  );
  const rejection = expect(run).rejects.toThrow('BACKUP_FAILED');
  await Promise.race([downloadStarted, run]);
  try {
    expect((await records(date)).map(({ record }) => record)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation: 'workflow/run', state: 'started' }),
        expect.objectContaining({ operation: 'workflow/export-d1', state: 'started' }),
        expect.objectContaining({ operation: 'workflow/download-and-compress', state: 'started' }),
      ]),
    );
  } finally {
    releaseDownload();
    await rejection;
  }
  expect((await records(date)).map(({ record }) => record)).toContainEqual(
    expect.objectContaining({
      operation: 'workflow/poll-download-store-sql',
      state: 'failed',
      error: { stage: 'download', classification: 'http-error', httpStatus: 503 },
    }),
  );
});

it('still schedules the backup when the trace cannot be written', async () => {
  const unavailable = { put: vi.fn().mockRejectedValue(new Error('R2')) } as unknown as R2Bucket;
  const e = env(unavailable);
  await expect(worker.scheduled(cron('2026-11-28', 21), e)).resolves.toBeUndefined();
  expect(e.BACKUP_WORKFLOW.create).toHaveBeenCalledWith({
    id: 'd1-backup-daily-2026-11-29',
    params: { scheduledAt: '2026-11-28T21:00:00.000Z' },
  });
});
