// @vitest-environment node
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { BACKUP_CRONS } from '../src/server/d1-backup/scheduler';
interface Scope {
  vars: {
    DOCUMENTS_ENABLED: string;
    DOCUMENT_JOBS_ENABLED?: string;
    DOCUMENT_CRON_ENABLED?: string;
    RENEWAL_CONTINUATION_ENABLED?: string;
  };
  r2_buckets: Array<{ binding: string }>;
  services?: unknown[];
  queues: { consumers: unknown[] };
  triggers: { crons: unknown[] };
  workers_dev: boolean;
  preview_urls: boolean;
}
function config(text = readFileSync('wrangler.jsonc', 'utf8')) {
  return JSON.parse(text.replace(/^\s*\/\/.*$/gmu, '').replace(/,\s*([}\]])/gu, '$1')) as Scope & {
    env: { production: Scope & { secrets: { required: string[] } }; foundation: Scope };
  };
}
it('production internal commissioning keeps public closure, private recovery and legacy environments unchanged', () => {
  const c = config();
  for (const env of [c, c.env.production, c.env.foundation]) {
    expect(env.vars.DOCUMENTS_ENABLED).toBe('false');
    expect(env.r2_buckets.map((b: { binding: string }) => b.binding)).toEqual(
      env === c.env.production
        ? ['DOCS_QUARANTINE', 'DOCUMENT_QUEUE_CUSTODY']
        : ['DOCS_QUARANTINE'],
    );
    expect(env.services ?? []).toEqual(
      env === c.env.production
        ? [
            {
              binding: 'DOCUMENT_BACKUP_CAPABILITY',
              service: 'mayisigorta-document-backup',
              entrypoint: 'DocumentBackupCapability',
            },
            {
              binding: 'OPS_BACKUP_STATUS',
              service: 'mayisigorta-backup-status',
              entrypoint: 'BackupStatus',
            },
          ]
        : [],
    );
    expect(env.vars.DOCUMENT_JOBS_ENABLED ?? 'false').toBe(
      env === c.env.production ? 'true' : 'false',
    );
    expect(env.vars.DOCUMENT_CRON_ENABLED ?? 'false').toBe(
      env === c.env.production ? 'true' : 'false',
    );
  }
  expect(c.env.production.queues.consumers).toEqual([
    {
      queue: 'mayisigorta-document-jobs-v2',
      max_batch_size: 1,
      max_batch_timeout: 1,
      max_concurrency: 1,
      max_retries: 5,
      dead_letter_queue: 'mayisigorta-document-jobs-v2-dlq',
    },
  ]);
  expect(c.env.production.triggers.crons).toEqual(['* * * * *', '*/5 * * * *']);
  expect(c.env.production.workers_dev).toBe(false);
  expect(c.env.production.preview_urls).toBe(false);
  const prior = config(
    execFileSync('git', ['show', '37a42375ea161d3d1f00a3eced9da6ac2a25931b:wrangler.jsonc'], {
      encoding: 'utf8',
    }),
  );
  const unchanged = structuredClone(c);
  unchanged.env.production.triggers.crons = ['*/5 * * * *'];
  delete unchanged.env.production.vars.RENEWAL_CONTINUATION_ENABLED;
  unchanged.env.production.services = unchanged.env.production.services?.slice(0, 1);
  expect(unchanged.env.production.secrets.required).toEqual([
    ...prior.env.production.secrets.required,
    'TURNSTILE_SITE_KEY',
    'TURNSTILE_SECRET',
  ]);
  unchanged.env.production.secrets.required = prior.env.production.secrets.required;
  expect(unchanged).toEqual(prior);
  const previousBackup = JSON.parse(
    execFileSync('git', ['show', '9c0fb032375a14611d6f945d2ce4fc6ca29ecd50:wrangler.backup.json'], {
      encoding: 'utf8',
    }),
  );
  expect(JSON.parse(readFileSync('wrangler.backup.json', 'utf8'))).toEqual({
    ...previousBackup,
    triggers: { crons: BACKUP_CRONS },
  });
});
it('production leaf has one EU document recovery binding and no additional authority or exposure', () => {
  const leaf = config(readFileSync('wrangler.document-backup.jsonc', 'utf8'));
  expect(leaf).toEqual({
    $schema: 'node_modules/wrangler/config-schema.json',
    name: 'mayisigorta-document-backup',
    account_id: 'af9fc98cb8d5f5508d58057bc794d863',
    main: 'src/server/documents/private-backup-worker.ts',
    compatibility_date: '2026-09-01',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: false,
    preview_urls: false,
    routes: [],
    triggers: { crons: [] },
    r2_buckets: [
      {
        binding: 'DOCUMENT_BACKUP_STORAGE',
        bucket_name: 'mayisigorta-documents-recovery',
        jurisdiction: 'eu',
      },
    ],
  });
});
it('private leaf exposes only create/observation/denied fetch; CRM cannot import/re-export its raw storage authority', () => {
  const file = ts.createSourceFile(
    'leaf.ts',
    readFileSync('src/server/documents/private-backup-worker.ts', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names: string[] = [];
  const found = file.statements.find(
    (s) => ts.isClassDeclaration(s) && s.name?.text === 'DocumentBackupCapability',
  );
  expect(found !== undefined).toBe(true);
  if (found && ts.isClassDeclaration(found))
    for (const member of found.members)
      if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name))
        names.push(member.name.text);
  expect(names.sort()).toEqual(['createAndVerify', 'fetch', 'observeBackup']);
  const entry = readFileSync('src/server/worker.ts', 'utf8');
  expect(entry.includes('private-backup-worker')).toBe(false);
  const composition = readFileSync('src/server/documents/private-capabilities.ts', 'utf8');
  expect(composition.includes('private-backup-worker')).toBe(false);
  expect(composition.includes('DOCUMENT_BACKUP_STORAGE')).toBe(false);
  expect(composition.includes('createR2DocumentBackupAdapter')).toBe(false);
});
