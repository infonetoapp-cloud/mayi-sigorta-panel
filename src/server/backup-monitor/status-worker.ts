import { WorkerEntrypoint } from 'cloudflare:workers';
import { DAILY_BACKUP_FRESHNESS_MS } from './evidence';
import { observeBackup, type BackupReader } from './observer';

interface Env {
  RECOVERY: Pick<R2Bucket, 'list' | 'head' | 'get'>;
}

function recoveryReader(bucket: Env['RECOVERY']): BackupReader {
  return {
    async list(prefix, cursor) {
      const page = await bucket.list({ prefix, cursor, limit: 100 });
      return {
        keys: page.objects.map(({ key }) => key),
        cursor: page.truncated ? page.cursor : undefined,
      };
    },
    head: (key) => bucket.head(key),
    async readJSON(key, maxBytes) {
      if (!key.endsWith('/manifest.json') && !key.endsWith('/COMPLETE.json'))
        throw new Error('BACKUP_METADATA_ONLY');
      const object = await bucket.get(key);
      if (!object || object.size > maxBytes) {
        if (object) void object.body.cancel().catch(() => undefined);
        throw new Error('BACKUP_METADATA_UNAVAILABLE');
      }
      return object.json<unknown>();
    },
  };
}

export class BackupStatus extends WorkerEntrypoint<Env> {
  async latest() {
    // This is the current daily publication window. The CRM separately checks its shorter target.
    const { status, checkedAt, reason, exportAt, completeAt } = await observeBackup(
      recoveryReader(this.env.RECOVERY),
      Date.now(),
      DAILY_BACKUP_FRESHNESS_MS,
    );
    if (status === 'QUERY_OR_PROVIDER_FAILURE') {
      console.warn({ event: 'BACKUP_STATUS_READ_FAILED', reason });
    }
    return { status, checkedAt, reason, exportAt, completeAt };
  }

  async fetch(request: Request) {
    if (
      request.method !== 'GET' ||
      request.url !== 'https://backup-observer.invalid/internal/latest'
    )
      return new Response(null, { status: 404 });
    return Response.json(await this.latest(), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }
}

// Only the named service entrypoint can read backup metadata.
export default { fetch: () => new Response(null, { status: 404 }) };
