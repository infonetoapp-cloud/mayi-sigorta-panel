// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localAuthFixture } from './support/local-auth-fixture';
let f: Awaited<ReturnType<typeof localAuthFixture>>;
let owner: Awaited<ReturnType<typeof f.seed>>;
beforeAll(async () => {
  f = await localAuthFixture();
  owner = await f.seed('regular-owner', 'OWNER');
});
afterAll(async () => {
  await f?.mf.dispose();
});
async function signedIn(id: string) {
  const session = await f.session(id);
  const csrf = await f.csrf(session.cookie);
  const headers = { 'idempotency-key': crypto.randomUUID() };
  const send = (step: string, body: unknown, token = csrf) =>
    f.request('/api/personnel/owner/' + step, 'POST', session.cookie, body, token, headers);
  return { session, send };
}
it.each([
  'create',
  'permissions',
  'reset',
  'suspend',
  'inactivate',
  'reactivate',
  'promote',
  'demote',
  'transfer',
])('allows an active owner to complete %s without repeating their password', async (kind) => {
  const actor = kind === 'transfer' ? await f.seed('transfer-actor', 'OWNER') : owner;
  const target = await f.seed('employee-' + kind, kind === 'demote' ? 'OWNER' : 'MEMBER');
  if (kind === 'reactivate') {
    for (const code of ['customer.read', 'policy.read'])
      await f.db
        .prepare(
          "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,'ASSIGNED')",
        )
        .bind(crypto.randomUUID(), target.membershipId, code)
        .run();
    await f.db
      .prepare(
        "UPDATE agency_memberships SET status='INACTIVE',inactivated_at=?,version=version+1,permission_version=permission_version+1 WHERE id=?",
      )
      .bind(new Date().toISOString(), target.membershipId)
      .run();
  }
  const command =
    kind === 'create'
      ? {
          kind,
          name: 'Test Employee',
          email: 'newuser@example.invalid',
          template: 'personel',
          grants: [],
        }
      : {
          kind,
          targetId: target.membershipId,
          expectedVersion: kind === 'reactivate' ? 2 : 1,
          reason: 'Synthetic change',
          ...(['permissions', 'promote', 'demote'].includes(kind) ? { grants: [] } : {}),
          ...(kind === 'transfer' ? { oldOwnerGrants: [], newOwnerGrants: [] } : {}),
        };
  const { send, session } = await signedIn(actor.id);
  const grant = await send('grants', command);

  expect(grant.status).toBe(200);
  const { data } = (await grant.json()) as { data: { grantEvidenceToken: string } };
  const body = { command, grantEvidenceToken: data.grantEvidenceToken };
  const saved = await send('commands', body);
  expect(saved.status).toBe(kind === 'create' ? 201 : 200);
  const retry = await send('commands', body);
  if (kind === 'transfer') expect(retry.ok).toBe(false);
  else if (['reset', 'reactivate', 'create'].includes(kind)) {
    expect(retry.status).toBe(409);
    expect(await retry.text()).not.toContain('temporaryPassword');
  } else expect(retry.status).toBe(200);
  if (kind === 'reactivate') {
    const entries = await f.db
      .prepare(
        'SELECT permission_code FROM membership_permissions WHERE membership_id=? AND finance_approved=1 ORDER BY permission_code',
      )
      .bind(target.membershipId)
      .all<{ permission_code: string }>();
    expect(entries.results.map((g) => g.permission_code)).toEqual([
      'finance.manage',
      'finance.read',
    ]);
  }
  expect(
    await f.db
      .prepare('SELECT recent_password_at FROM local_sessions WHERE token_hash=?')
      .bind(session.hash)
      .first(),
  ).toEqual({ recent_password_at: null });
});
it('denies staff, missing CSRF, changed payload and an owner signed out after approval', async () => {
  const target = await f.seed('denied-worker');
  const staff = await signedIn(target.id);
  const { send, session } = await signedIn(owner.id);
  const command = {
    kind: 'reset',
    targetId: target.membershipId,
    expectedVersion: 1,
    reason: 'Synthetic change',
  };
  expect((await staff.send('grants', command)).status).toBe(403);
  expect((await send('grants', command, '')).ok).toBe(false);
  const { data } = (await (await send('grants', command)).json()) as {
    data: { grantEvidenceToken: string };
  };
  const body = { command, grantEvidenceToken: data.grantEvidenceToken };
  expect((await staff.send('commands', body)).status).toBe(403);
  expect((await send('commands', { ...body, command: { ...command, kind: 'suspend' } })).ok).toBe(
    false,
  );
  await f.db
    .prepare('UPDATE local_sessions SET revoked_at=? WHERE token_hash=?')
    .bind(Date.now(), session.hash)
    .run();
  expect((await send('commands', body)).status).toBe(401);
  expect(
    await f.db
      .prepare('SELECT version FROM agency_memberships WHERE id=?')
      .bind(target.membershipId)
      .first(),
  ).toEqual({ version: 1 });
});
