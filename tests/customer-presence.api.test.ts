// @vitest-environment node
import { expect, it } from 'vitest';
import { loadLocalSession } from '../src/server/auth/session';
import { localAuthFixture } from './support/local-auth-fixture';
import { createOnboardingTemplateGrants } from '../src/shared/permissions';

it('coordinates by customer and employee in D1 without leaking identities or changing customer records', async () => {
  const f = await localAuthFixture();
  try {
    const owner = await f.seed('contact-owner', 'OWNER');
    const users = ['ahmet', 'ayse'];
    for (const name of users) {
      const person = await f.seed(name);
      await f.db.batch(
        createOnboardingTemplateGrants('personel').map((g) =>
          f.db
            .prepare(
              'INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,?)',
            )
            .bind(crypto.randomUUID(), person.membershipId, g.permission_code, g.scope),
        ),
      );
    }
    const cookies = await Promise.all(
      [...users, owner.id].map(async (name) => (await f.session(name)).cookie),
    );
    const tokens = await Promise.all(cookies.map((cookie) => f.csrf(cookie)));
    const idle = await f.session(owner.id);
    const lastSeen = async () =>
      f.db
        .prepare('SELECT last_seen_at FROM local_sessions WHERE token_hash=?')
        .bind(idle.hash)
        .first<number>('last_seen_at');
    const original = await lastSeen();
    const later = original! + 16 * 60000;
    const requestFor = (path: string) =>
      new Request('https://panel.mayisigorta.com' + path, {
        method: 'POST',
        headers: { cookie: idle.cookie },
      });
    await loadLocalSession(f.db, requestFor('/api/customers/shared/presence'), false, later);
    expect(await lastSeen()).toBe(original);
    await loadLocalSession(f.db, requestFor('/api/customers/shared/notes'), false, later);
    expect(await lastSeen()).toBe(later);
    for (const customer of ['shared', 'other']) {
      await f.db
        .prepare(
          "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id) VALUES(?,'agency-auth-test','INDIVIDUAL','Ortak Müşteri','Ortak','Müşteri',?)",
        )
        .bind(customer, owner.membershipId)
        .run();
    }
    const request = (i: number, body: unknown, id = 'shared', csrf = tokens[i]) =>
      f.request('/api/customers/' + id + '/presence', 'POST', cookies[i]!, body, csrf);
    const send = async (i: number, body: unknown, id = 'shared') => {
      const r = await request(i, body, id);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toContain('no-store');
      const { data } = (await r.json()) as { data: { viewers: string[] } };
      expect(Object.keys(data)).toEqual(['viewers']);
      expect(JSON.stringify(data)).not.toMatch(/membership-|@|agency-auth-test/);
      return data.viewers;
    };
    const tab = (view = crypto.randomUUID()) => ({ action: 'watch', view });
    const a = tab(),
      b = tab(),
      c = tab(),
      duplicate = tab();
    expect((await request(0, a, 'absent')).status).toBe(404);
    expect((await request(0, a, 'shared', 'wrong')).status).toBe(403);
    for (const body of [
      { ...a, membershipId: owner.membershipId },
      { action: 'start' },
      { action: 'finish', until: 5 },
      { action: 'check' },
    ]) {
      expect((await request(0, body)).status).toBe(400);
    }
    expect(await send(0, a)).toEqual([]);
    expect(await send(0, duplicate)).toEqual([]);
    expect(await send(1, b)).toEqual(['Synthetic ahmet']);
    expect(await send(2, c)).toEqual(['Synthetic ahmet', 'Synthetic ayse']);
    expect(await send(0, a)).toEqual(['Synthetic ayse', 'Synthetic contact-owner']);
    expect(await send(1, b, 'other')).toEqual([]);
    const foreign = await f.seed('other-owner', 'OWNER', false, 'unrelated-agency');
    const outsider = (await f.session(foreign.id)).cookie;
    const denied = await f.request(
      '/api/customers/shared/presence',
      'POST',
      outsider,
      a,
      await f.csrf(outsider),
    );
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toMatch(/ahmet|ayse|viewers/i);
    const leave = (entry: typeof a) => ({ ...entry, action: 'leave' });
    await send(1, leave(a));
    await send(0, leave(duplicate));
    expect(await send(2, c)).toEqual(['Synthetic ahmet', 'Synthetic ayse']);
    await send(0, leave(a));
    expect(await send(2, c)).toEqual(['Synthetic ayse']);
    await f.db.prepare('UPDATE customer_presence SET view_until=1').run();
    expect(await send(2, c)).toEqual([]);
    expect(await f.db.prepare('SELECT COUNT(*) n FROM customer_presence').first('n')).toBe(1);
    expect(
      await f.db.prepare("SELECT version FROM customers WHERE id='shared'").first('version'),
    ).toBe(1);
    await f.db
      .prepare(
        "UPDATE customers SET archived_at=?,archived_by_membership_id='membership-contact-owner',archive_reason_code='DUPLICATE',version=version+1 WHERE id='shared'",
      )
      .bind(new Date().toISOString())
      .run();
    expect((await request(0, a)).status).toBe(404);
  } finally {
    await f.mf.dispose();
  }
});
