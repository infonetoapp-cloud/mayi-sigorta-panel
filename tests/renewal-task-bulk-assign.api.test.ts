// @vitest-environment node
// O4 toplu atama — sentetik veri.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import miniflare from 'miniflare';
import { createApp, type Env } from '../src/server/index';
import type { AuthenticatedUserContext } from '../src/server/auth/identity';
import type { AuthenticatedPrincipal } from '../src/server/auth/types';

const { Miniflare, convertV4MiniflareOptions } = miniflare;
const root = resolve(__dirname, '..');
const AGENCY = 'bulk-agency';
const ORIGIN = 'https://panel.mayisigorta.com';
const T0 = '2026-09-24T06:00:00.000Z';

const ctx = (userId: string, membershipId: string, type: 'OWNER' | 'MEMBER') =>
  ({
    userId,
    identityId: `${userId}-identity`,
    assurance: 'NORMAL',
    memberships: [
      { id: membershipId, agencyId: AGENCY, type, status: 'ACTIVE', permissionVersion: 2 },
    ],
  }) satisfies AuthenticatedUserContext;
const owner = ctx('bulk-owner', 'bulk-owner-m', 'OWNER');
const member = ctx('bulk-member', 'bulk-member-m', 'MEMBER');
const principal = { subject: 'bulk-subject' } as AuthenticatedPrincipal;

describe('O4 toplu takip ataması', () => {
  let mf: miniflare.Miniflare;
  let db: D1Database;
  let env: Env;

  async function call(context: AuthenticatedUserContext, body: unknown, key: string) {
    const app = createApp({
      createSessionVerifier: (config) => ({ config, verify: async () => principal }),
      createResolver: () => ({ resolve: async () => context }) as never,
    });
    const csrfResponse = await app.request(`${ORIGIN}/api/csrf-token`, { method: 'GET' }, env);
    const csrf = ((await csrfResponse.json()) as { data: { token: string } }).data.token;
    return app.request(
      `${ORIGIN}/api/tasks/bulk-assign`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          'X-CSRF-Token': csrf,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(body),
      },
      env,
    );
  }

  async function open(prefix: string, limit = 1000) {
    return (
      await db
        .prepare(
          `SELECT t.id taskId,t.renewal_id renewalId,t.version expectedTaskVersion,r.version expectedRenewalVersion,
                  t.assignee_membership_id task_assignee,r.assignee_membership_id renewal_assignee
             FROM tasks t JOIN renewal_opportunities r ON r.id=t.renewal_id
            WHERE t.id LIKE ? ORDER BY t.id LIMIT ?`,
        )
        .bind(`${prefix}%`, limit)
        .all<{
          taskId: string;
          renewalId: string;
          expectedTaskVersion: number;
          expectedRenewalVersion: number;
          task_assignee: string | null;
          renewal_assignee: string | null;
        }>()
    ).results;
  }
  const items = (rows: Awaited<ReturnType<typeof open>>) =>
    rows.map(({ taskId, renewalId, expectedTaskVersion, expectedRenewalVersion }) => ({
      taskId,
      renewalId,
      expectedTaskVersion,
      expectedRenewalVersion,
    }));
  const audits = async () =>
    (
      await db
        .prepare(
          `SELECT target_id,metadata_json FROM audit_events WHERE action='renewal.task.bulk_assigned'`,
        )
        .all<{ target_id: string; metadata_json: string }>()
    ).results;

  async function seedTasks(prefix: string, count: number, branch: string, assignee: string | null) {
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
         INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
           assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
         SELECT ?||'-p'||printf('%04d',i),?,'bulk-customer','bulk-insurer',?,?,'bulk-pay','bulk-owner-m',
           upper(?)||printf('%04d',i),upper(replace(?,'-',''))||printf('%04d',i),'2026-01-01','2026-11-01',1000,'TRY' FROM n`,
      )
      .bind(count, prefix, AGENCY, `${branch}-product`, branch, prefix, prefix)
      .run();
    await db
      .prepare(
        `INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id,state,version,created_at,updated_at)
         SELECT replace(id,'-p','-r'),agency_id,id,?,'CONTACT_PENDING',1,?,? FROM policies WHERE id LIKE ?`,
      )
      .bind(assignee, T0, T0, `${prefix}-p%`)
      .run();
    await db
      .prepare(
        `INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,status,actor_kind,version,created_at,updated_at)
         SELECT replace(id,'-r','-t'),agency_id,'bulk-customer',id,'RENEWAL_FOLLOWUP','Yenileme takibi',?,?,'OPEN','SYSTEM',1,?,?
           FROM renewal_opportunities WHERE id LIKE ?`,
      )
      .bind(T0, assignee, T0, T0, `${prefix}-r%`)
      .run();
  }

  async function activate(
    user: string,
    membership: string,
    type: 'OWNER' | 'MEMBER',
    email: string,
  ) {
    await db.batch([
      db.prepare(`INSERT INTO users(id,status,version) VALUES(?,'INACTIVE',1)`).bind(user),
      db
        .prepare(
          `INSERT INTO agency_memberships(id,agency_id,user_id,type,status,permission_version,version,invitation_email,invitation_expires_at)
           VALUES(?,?,?,?,'INVITED',1,1,?,'2099-01-01T00:00:00.000Z')`,
        )
        .bind(membership, AGENCY, user, type, email),
      db
        .prepare(
          `INSERT INTO auth_identities(id,user_id,issuer,subject,verified_email,status)
           VALUES(?,?,'https://issuer.example.invalid',?,?,'ACTIVE')`,
        )
        .bind(`${user}-identity`, user, `${user}-subject`, email),
    ]);
    await db.prepare(`UPDATE users SET status='ACTIVE',version=2 WHERE id=?`).bind(user).run();
    await db
      .prepare(
        `UPDATE agency_memberships SET status='ACTIVE',activated_at='2026-01-01T00:00:00.000Z',permission_version=2,version=2 WHERE id=?`,
      )
      .bind(membership)
      .run();
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: 'export default { fetch() { return new Response(null); } }',
        d1Databases: { DB: '00000000-0000-0000-0000-0000000000b4' },
      }),
    );
    db = await mf.getD1Database('DB');
    env = { DB: db, CSRF_SECRET: 'test-csrf-secret-that-is-long-enough' } satisfies Env;
    for (const file of readdirSync(resolve(root, 'db/migrations'))
      .filter((name) => /^\d{4}_.*\.sql$/.test(name))
      .sort())
      for (const statement of readFileSync(resolve(root, 'db/migrations', file), 'utf8')
        .split('--> statement-breakpoint')
        .map((part) => part.trim())
        .filter(Boolean))
        await db.prepare(statement).run();

    await db
      .prepare(`INSERT INTO agencies(id,status) VALUES(?, 'PROVISIONING')`)
      .bind(AGENCY)
      .run();
    await activate('bulk-owner', 'bulk-owner-m', 'OWNER', 'owner@example.invalid');
    await db
      .prepare(
        `UPDATE agencies SET status='ACTIVE',bootstrap_completed_at='2026-01-01T00:00:00.000Z',activated_at='2026-01-01T00:00:00.000Z',version=2 WHERE id=?`,
      )
      .bind(AGENCY)
      .run();
    await activate('bulk-member', 'bulk-member-m', 'MEMBER', 'member@example.invalid');
    await activate('bulk-blind', 'bulk-blind-m', 'MEMBER', 'blind@example.invalid');
    await db.batch([
      db.prepare(
        `INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES
          ('bm1','bulk-member-m','task.read','ASSIGNED'),('bm2','bulk-member-m','renewal.read','ASSIGNED'),
          ('bm3','bulk-member-m','customer.read','AGENCY'),('bm4','bulk-member-m','policy.read','AGENCY'),
          ('bb1','bulk-blind-m','task.read','ASSIGNED'),('bb2','bulk-blind-m','renewal.read','ASSIGNED')`,
      ),
      db.prepare(
        `INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
         VALUES('bulk-customer','${AGENCY}','INDIVIDUAL','Sentetik Müşteri','Sentetik','Müşteri','bulk-owner-m')`,
      ),
      db.prepare(
        `INSERT INTO insurers(id,agency_id,code,name) VALUES('bulk-insurer','${AGENCY}','INS','Sigorta')`,
      ),
      db.prepare(
        `INSERT INTO insurance_branches(id,agency_id,code,name,data_classification)
         VALUES('auto','${AGENCY}','AUTO','Kasko','GENERAL'),('health','${AGENCY}','HEALTH','Sağlık','HEALTH')`,
      ),
      db.prepare(
        `INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name)
         VALUES('auto-product','${AGENCY}','bulk-insurer','auto','AUTO','Kasko'),
               ('health-product','${AGENCY}','bulk-insurer','health','HLT','Sağlık')`,
      ),
      db.prepare(
        `INSERT INTO payment_methods(id,agency_id,code,name) VALUES('bulk-pay','${AGENCY}','CASH','Nakit')`,
      ),
    ]);
    await seedTasks('bulk-a', 500, 'auto', null);
    await seedTasks('bulk-b', 3, 'auto', null);
    await seedTasks('bulk-h', 2, 'health', null);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await mf.dispose();
  });

  it('rota kayıtlı', () => {
    expect(createApp().routes.map(({ method, path }) => `${method} ${path}`)).toContain(
      'POST /api/tasks/bulk-assign',
    );
  });

  it('500 atanmamış takibi tek işlemle atar; denetimde tek kayıt ve kalem sayısı; tekrar deneme yeniden yazmaz', async () => {
    const rows = await open('bulk-a-t');
    expect(rows).toHaveLength(500);
    expect(rows.every((r) => r.task_assignee === null && r.renewal_assignee === null)).toBe(true);
    const body = { assigneeMembershipId: 'bulk-member-m', items: items(rows) };
    const first = await call(owner, body, 'bulk-key-1');
    expect(first.status, await first.clone().text()).toBe(200);
    const envelope = (await first.json()) as {
      data: { count: number; items: unknown[] };
      replayed: boolean;
    };
    expect(envelope).toMatchObject({ replayed: false, data: { count: 500 } });
    const after = await open('bulk-a-t');
    expect(
      after.every(
        (r) =>
          r.task_assignee === 'bulk-member-m' &&
          r.renewal_assignee === 'bulk-member-m' &&
          r.expectedTaskVersion === 2 &&
          r.expectedRenewalVersion === 2,
      ),
    ).toBe(true);
    const logged = await audits();
    expect(logged).toHaveLength(1);
    expect(logged[0]!.target_id).toBe('bulk-member-m');
    expect(JSON.parse(logged[0]!.metadata_json)).toMatchObject({
      itemCount: 500,
      afterAssigneeMembershipId: 'bulk-member-m',
    });

    const replay = await call(owner, body, 'bulk-key-1');
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { replayed: boolean }).replayed).toBe(true);
    expect(await audits()).toHaveLength(1);
    expect((await open('bulk-a-t', 1))[0]!.expectedTaskVersion).toBe(2);

    const changed = await call(owner, { ...body, items: body.items.slice(1) }, 'bulk-key-1');
    expect(changed.status).toBe(409);
  });

  it('yalnız sahip toplu atama yapabilir', async () => {
    const res = await call(
      member,
      { assigneeMembershipId: 'bulk-member-m', items: items(await open('bulk-b-t')) },
      'bulk-key-m',
    );
    expect(res.status).toBe(403);
    expect((await open('bulk-b-t')).every((r) => r.task_assignee === null)).toBe(true);
  });

  it('bir kalemin sürümü eskiyse hiçbir kalem yazılmaz', async () => {
    const list = items(await open('bulk-b-t'));
    list[2] = { ...list[2]!, expectedTaskVersion: 7 };
    const res = await call(
      owner,
      { assigneeMembershipId: 'bulk-member-m', items: list },
      'bulk-key-stale',
    );
    expect(res.status).toBe(409);
    expect(
      (await open('bulk-b-t')).every(
        (r) => r.task_assignee === null && r.expectedTaskVersion === 1,
      ),
    ).toBe(true);
  });

  it('takipleri göremeyecek çalışana atama reddedilir', async () => {
    const res = await call(
      owner,
      { assigneeMembershipId: 'bulk-blind-m', items: items(await open('bulk-b-t')) },
      'bulk-key-blind',
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'ASSIGNEE_NOT_ASSIGNABLE',
    );
    expect((await open('bulk-b-t')).every((r) => r.task_assignee === null)).toBe(true);
  });

  it('sağlık branşı: sağlık okuma yetkisi olmayan sahip atayamaz', async () => {
    const res = await call(
      owner,
      { assigneeMembershipId: 'bulk-owner-m', items: items(await open('bulk-h-t')) },
      'bulk-key-health',
    );
    expect(res.status).toBe(403);
    expect((await open('bulk-h-t')).every((r) => r.task_assignee === null)).toBe(true);
  });

  it('bilinmeyen kalem 404; tekrar eden ve 500 üstü kalem 400', async () => {
    const list = items(await open('bulk-b-t'));
    const unknown = await call(
      owner,
      {
        assigneeMembershipId: 'bulk-member-m',
        items: [...list.slice(0, 2), { ...list[2]!, taskId: 'baska-acente-takibi' }],
      },
      'bulk-key-unknown',
    );
    expect(unknown.status).toBe(404);
    const dup = await call(
      owner,
      { assigneeMembershipId: 'bulk-member-m', items: [list[0], list[0]] },
      'bulk-key-dup',
    );
    expect(dup.status).toBe(400);
    const many = Array.from({ length: 501 }, (_, i) => ({
      ...list[0]!,
      taskId: `t${i}`,
      renewalId: `r${i}`,
    }));
    expect(
      (await call(owner, { assigneeMembershipId: 'bulk-member-m', items: many }, 'bulk-key-many'))
        .status,
    ).toBe(400);
    expect((await open('bulk-b-t')).every((r) => r.task_assignee === null)).toBe(true);
  });

  it('kendine atama: sahip uygun hedeftir', async () => {
    const res = await call(
      owner,
      { assigneeMembershipId: 'bulk-owner-m', items: items(await open('bulk-b-t')) },
      'bulk-key-self',
    );
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await open('bulk-b-t')).every((r) => r.task_assignee === 'bulk-owner-m')).toBe(true);
  });
});
