// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { IdentityResolutionError } from '../src/server/auth/identity';
import { SessionVerificationError } from '../src/server/auth/errors';
import { createApp } from '../src/server/index';
import { localAuthFixture } from './support/local-auth-fixture';

let fixture: Awaited<ReturnType<typeof localAuthFixture>>;
let owner: string;
let member: string;

beforeAll(async () => {
  fixture = await localAuthFixture();
  await fixture.seed('operational-owner', 'OWNER');
  await fixture.seed('operational-member');
  owner = (await fixture.session('operational-owner')).cookie;
  member = (await fixture.session('operational-member')).cookie;
}, 180000);
afterAll(async () => fixture?.mf.dispose());

const routes = [['/api/claims', '/api/claims/commands']] as const;

it('keeps retired finance reads and writes unavailable to owners and members', async () => {
  for (const cookie of [owner, member]) {
    expect((await fixture.request('/api/finance/receivables', 'GET', cookie)).status).toBe(404);
    expect((await fixture.request('/api/finance/receivables/missing', 'GET', cookie)).status).toBe(
      404,
    );
    const csrf = await fixture.csrf(cookie);
    const write = await fixture.request('/api/finance/commands', 'POST', cookie, {}, csrf);
    expect(write.status).toBe(404);
  }
});

it.each(routes)('distinguishes expired or unauthorized access for %s', async (list) => {
  expect((await fixture.request(list, 'GET', owner)).status).toBe(200);
  expect((await fixture.request(list)).status).toBe(401);
  expect((await fixture.request(list, 'GET', '__Host-mayi-session=invalid')).status).toBe(401);
  expect((await fixture.request(list, 'GET', member)).status).toBe(403);
  expect((await fixture.request(list + '/missing', 'GET', owner)).status).toBe(404);
});

it.each(routes)(
  'keeps verification and identity dependency failures retryable for %s',
  async (list, commands) => {
    const failingVerifier = createApp({
      createSessionVerifier: (config) => ({
        config,
        async verify() {
          throw new SessionVerificationError('CONFIGURATION_ERROR');
        },
      }),
    });
    const failingIdentity = createApp({
      createResolver: () => ({
        async resolve() {
          throw new IdentityResolutionError('DATABASE_ERROR');
        },
      }),
    });
    const options = { headers: { cookie: owner } };
    for (const app of [failingVerifier, failingIdentity]) {
      const response = await app.request(fixture.env.PANEL_ORIGIN + list, options, fixture.env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE' },
      });
      const detail = await app.request(
        fixture.env.PANEL_ORIGIN + list + '/unknown',
        options,
        fixture.env,
      );
      expect(detail.status).toBe(503);
      const write = await app.request(
        fixture.env.PANEL_ORIGIN + commands,
        {
          method: 'POST',
          headers: { cookie: owner, origin: String(fixture.env.PANEL_ORIGIN) },
        },
        fixture.env,
      );
      expect(write.status).toBe(503);
    }
    expect((await fixture.request(list, 'GET', owner)).status).toBe(200);
  },
);
