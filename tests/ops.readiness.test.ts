// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/index';
import { localAuthFixture } from './support/local-auth-fixture';
import journal from '../db/migrations/meta/_journal.json';
import { readdirSync } from 'node:fs';
const files = readdirSync('db/migrations')
  .filter((name) => name.endsWith('.sql'))
  .sort();
const deployed = [...files];
const note = '0042_renewal_internal_note.sql';
const shared = '0042_shared_customer_visibility.sql';
deployed.splice(deployed.indexOf(note), 2, shared, note);
async function seedHistory(names: string[]) {
  await fixture.db.batch([
    fixture.db.prepare('DELETE FROM d1_migrations'),
    ...names.map((name) =>
      fixture.db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(name),
    ),
  ]);
}

let fixture: Awaited<ReturnType<typeof localAuthFixture>>;
let owner: string;
let member: string;
beforeAll(async () => {
  fixture = await localAuthFixture();
  await fixture.seed('ops-owner', 'OWNER');
  await fixture.seed('ops-member');
  owner = (await fixture.session('ops-owner')).cookie;
  member = (await fixture.session('ops-member')).cookie;
  await fixture.db
    .prepare('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
    .run();
  await seedHistory(deployed);
}, 120000);
afterAll(async () => {
  await fixture?.mf.dispose();
});

function request(cookie?: string, backupAgeMs?: number) {
  const app = createApp({
    readBackupObservation:
      backupAgeMs === undefined
        ? undefined
        : async () => ({
            status: 'HEALTHY',
            checkedAt: Date.now() - 100,
            exportAt: Date.now() - backupAgeMs,
            reason: 'SYNTHETIC',
          }),
  });
  return app.request(
    'https://panel.mayisigorta.com/api/ops/readiness',
    { headers: cookie ? { cookie } : {} },
    fixture.env,
  );
}

it('accepts both actual 0042 orders and detects missing, extra, duplicate and reordered files', async () => {
  try {
    for (const [names, expected] of [
      [deployed, 'OK'],
      [files, 'OK'],
      [deployed.filter((name) => name !== note), 'MISMATCH'],
      [deployed.slice(0, -1), 'MISMATCH'],
      [[...deployed, 'unexpected.sql'], 'MISMATCH'],
      [files.map((name) => (name === note ? shared : name)), 'MISMATCH'],
      [[files[1]!, files[0]!, ...files.slice(2)], 'MISMATCH'],
    ] as const) {
      await seedHistory([...names]);
      const response = await request(owner, 60000);
      expect(await response.json()).toMatchObject({ data: { schema: expected } });
      if (expected !== 'OK') expect(response.status).toBe(503);
    }
  } finally {
    await seedHistory(deployed);
  }
});
it('requires a valid owner session and never exposes operational data to a member', async () => {
  for (const [cookie, status] of [
    [undefined, 401],
    [member, 403],
  ] as const) {
    const result = await request(cookie, 0);
    expect(result.status).toBe(status);
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).not.toHaveProperty('data');
  }
});
it('reports database and schema separately and fails closed when backup evidence is missing', async () => {
  const result = await request(owner);
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({
    success: false,
    data: {
      database: 'OK',
      schema: 'OK',
      backup: 'UNKNOWN',
      backupAgeMinutes: null,
      renewals: 'IDLE',
      renewalLastCompletedDate: null,
      documentJobs: 'INACTIVE',
    },
  });
});
it('reports the owning agency’s last completed renewal generation date', async () => {
  await fixture.db
    .prepare(
      'INSERT INTO renewal_generation_cursors(agency_id,last_successful_local_date) VALUES (?,?)',
    )
    .bind('agency-auth-test', '2026-11-28')
    .run();
  try {
    const result = await request(owner);
    expect(await result.json()).toMatchObject({
      data: { renewals: 'IDLE', renewalLastCompletedDate: '2026-11-28' },
    });
  } finally {
    await fixture.db
      .prepare('DELETE FROM renewal_generation_cursors WHERE agency_id=?')
      .bind('agency-auth-test')
      .run();
  }
});
it('keeps a verified daily backup current and returns the next scheduled backup', async () => {
  const current = await request(owner, 46 * 60_000);
  expect(current.status).toBe(200);
  const { data } = (await current.json()) as {
    data: {
      backup: string;
      backupAgeMinutes: number;
      backupNextScheduledAt: string;
      checkedAt: string;
    };
  };
  expect(['OK', 'PENDING']).toContain(data.backup);
  expect(data.backupAgeMinutes).toBe(46);
  expect(data.backupNextScheduledAt).toMatch(/T21:00:00\.000Z$/);
  expect(Date.parse(data.backupNextScheduledAt)).toBeGreaterThan(Date.parse(data.checkedAt));
  const stale = await request(owner, 27 * 60 * 60_000);
  expect(stale.status).toBe(503);
  expect(await stale.json()).toMatchObject({ data: { backup: 'STALE', backupAgeMinutes: 1620 } });
});
it('keeps production document worker and scheduler visible when employee access is off', async () => {
  const result = await createApp().request(
    'https://panel.mayisigorta.com/api/ops/readiness',
    { headers: { cookie: owner } },
    {
      ...fixture.env,
      DOCUMENTS_ENABLED: 'false',
      DOCUMENT_JOBS_ENABLED: 'true',
      DOCUMENT_CRON_ENABLED: 'true',
    },
  );
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({
    data: {
      documentJobs: 'IDLE',
      documentAccessEnabled: false,
      documentWorkerEnabled: true,
      documentScheduleEnabled: true,
      documentLastSuccessAt: null,
    },
  });
});
it('distinguishes a pending agency document job from a stalled job', async () => {
  await fixture.seed('ops-doc-owner', 'OWNER', false, 'agency-document-ops');
  const documentOwner = (await fixture.session('ops-doc-owner')).cookie;
  const id = 'ops-test-reconcile';
  await fixture.db
    .prepare(
      "INSERT INTO background_jobs(id,agency_id,job_type) VALUES (?,'agency-document-ops','DOCUMENT_RECONCILE')",
    )
    .bind(id)
    .run();
  const app = createApp();
  const request = () =>
    app.request(
      'https://panel.mayisigorta.com/api/ops/readiness',
      { headers: { cookie: documentOwner } },
      { ...fixture.env, DOCUMENT_JOBS_ENABLED: 'true', DOCUMENT_CRON_ENABLED: 'true' },
    );
  expect(await (await request()).json()).toMatchObject({ data: { documentJobs: 'PENDING' } });
  await fixture.db
    .prepare(
      `INSERT INTO background_jobs(id,agency_id,job_type,available_at)
              VALUES ('ops-test-stalled','agency-document-ops','DOCUMENT_RECONCILE','2020-01-01T00:00:00.000Z')`,
    )
    .run();
  expect(await (await request()).json()).toMatchObject({ data: { documentJobs: 'ATTENTION' } });
});
it('reports schema drift separately and returns no false success', async () => {
  await fixture.db.prepare("UPDATE d1_migrations SET name='altered.sql' WHERE id=1").run();
  try {
    const result = await request(owner, 2000);
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({
      data: { database: 'OK', schema: 'MISMATCH', backup: 'OK' },
    });
  } finally {
    await fixture.db
      .prepare('UPDATE d1_migrations SET name=? WHERE id=1')
      .bind(`${journal.entries[0]!.tag}.sql`)
      .run();
  }
});

it('reads validated backup evidence from the private service binding after owner authorization', async () => {
  const app = createApp();
  const readStatus = vi.fn(async () => {
    const checkedAt = Date.now();
    return {
      status: 'HEALTHY',
      reason: 'COHERENT_RECENT_COMPLETE',
      checkedAt,
      completeAt: checkedAt - 70_000,
      exportAt: checkedAt - 82_000,
    };
  });
  const env = { ...fixture.env, OPS_BACKUP_STATUS: { latest: readStatus } };
  const route = 'https://panel.mayisigorta.com/api/ops/readiness';
  expect((await app.request(route, { headers: { cookie: member } }, env)).status).toBe(403);
  expect(readStatus).not.toHaveBeenCalled();
  const current = await app.request(route, { headers: { cookie: owner } }, env);
  expect(current.status).toBe(200);
  expect(await current.json()).toMatchObject({ data: { backup: 'OK', backupAgeMinutes: 1 } });
  expect(readStatus).toHaveBeenCalledExactlyOnceWith();
  readStatus.mockImplementationOnce(async () => ({
    status: 'HEALTHY',
    checkedAt: Date.now(),
    reason: 'INCOMPLETE',
    completeAt: Number.NaN,
    exportAt: Number.NaN,
  }));
  const malformed = await app.request(route, { headers: { cookie: owner } }, env);
  expect(malformed.status).toBe(503);
  expect(await malformed.json()).toMatchObject({ data: { backup: 'UNKNOWN' } });
});

it('returns a generic service-unavailable response when the session database is down', async () => {
  const response = await createApp().request(
    'https://panel.mayisigorta.com/api/ops/readiness',
    { headers: { cookie: owner } },
    {
      ...fixture.env,
      DB: {
        prepare: () => {
          throw new Error('synthetic db outage');
        },
      },
    },
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    success: false,
    error: { code: 'SERVICE_UNAVAILABLE' },
  });
});
it('Y4: günlük arka plan yazma bütçesini kaynak bazında bildirir; dolması hazır olmayı bozmaz', async () => {
  const day = new Date().toISOString().slice(0, 10);
  await fixture.db
    .prepare(
      `INSERT INTO daily_write_budget(utc_day,source,rows_written,updated_at)
       VALUES (?,'RENEWAL_GENERATION',30000,?),(?,'IMPORT',12000,?)`,
    )
    .bind(day, `${day}T01:00:00.000Z`, day, `${day}T01:00:00.000Z`)
    .run();
  const ok = (await (await request(owner, 60_000)).json()) as {
    data: { writeBudget: Record<string, unknown> };
  };
  expect(ok.data.writeBudget).toMatchObject({
    status: 'OK',
    used: 42_000,
    cap: 50_000,
    remaining: 8_000,
    renewalGeneration: 30_000,
    import: 12_000,
  });
  await fixture.db
    .prepare(
      `UPDATE daily_write_budget SET rows_written=rows_written+7900 WHERE utc_day=? AND source='IMPORT'`,
    )
    .bind(day)
    .run();
  const exhausted = await request(owner, 60_000);
  const body = (await exhausted.json()) as {
    success: boolean;
    data: { writeBudget: Record<string, unknown> };
  };
  expect(body.data.writeBudget).toMatchObject({ status: 'EXHAUSTED', remaining: 100 });
  await fixture.db.prepare('DELETE FROM daily_write_budget WHERE utc_day=?').bind(day).run();
});
