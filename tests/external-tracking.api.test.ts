import { verifySalesRecovery } from '../scripts/recovery/sales-data-proof';
import { verifySalesLossRecovery } from '../scripts/recovery/sales-loss-proof';
// @vitest-environment node
import { it, expect, afterAll, beforeAll, vi } from 'vitest';
import * as profile from '../src/shared/customer-profile';
import { localAuthFixture } from './support/local-auth-fixture';
import type { TrackingPage, SalesCommandResult } from '../src/shared/sales';

let f: Awaited<ReturnType<typeof localAuthFixture>>,
  owner: string,
  staff: string,
  foreign: string,
  customerId: string;
async function post(path: string, body: unknown, key = crypto.randomUUID(), cookie = owner) {
  return f.request('/api/' + path, 'POST', cookie, body, await f.csrf(cookie), {
    'idempotency-key': key,
  });
}
async function data<T>(r: Response, status = 200) {
  expect(r.status, await r.clone().text()).toBe(status);
  return ((await r.json()) as { data: T }).data;
}
async function list(filter = 'due', cookie = owner) {
  return data<TrackingPage>(await f.request('/api/sales-cases?tracking=' + filter, 'GET', cookie));
}
beforeAll(async () => {
  f = await localAuthFixture();
  await f.seed('track-owner', 'OWNER');
  await f.seed('track-staff');
  await f.seed('track-foreign', 'OWNER', false, 'other');
  for (const [code, scope] of [
    ['customer.read', 'AGENCY'],
    ['policy.read', 'AGENCY'],
    ['renewal.read', 'AGENCY'],
    ['quote.read', 'AGENCY'],
    ['quote.manage', 'AGENCY'],
    ['task.create', 'UNSCOPED'],
    ['task.read', 'ASSIGNED'],
    ['task.update', 'ASSIGNED'],
  ]) {
    await f.db
      .prepare(
        "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,'membership-track-staff',?,?)",
      )
      .bind(crypto.randomUUID(), code, scope)
      .run();
  }
  owner = (await f.session('track-owner')).cookie;
  staff = (await f.session('track-staff')).cookie;
  foreign = (await f.session('track-foreign')).cookie;
  await f.db.batch(
    [
      "INSERT INTO insurers(id,agency_id,code,name) VALUES('i','agency-auth-test','TR','Test Sigorta')",
      "INSERT INTO insurance_branches(id,agency_id,code,name,supports_vehicle_details) VALUES('b','agency-auth-test','TR','Kasko',1)",
      "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('h','agency-auth-test','H','Sağlık','HEALTH')",
      "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('pr','agency-auth-test','i','b','TR','Kasko')",
      "INSERT INTO payment_methods(id,agency_id,code,name) VALUES('pay','agency-auth-test','TR','Test')",
      "INSERT INTO loss_reasons(id,agency_id,code,name) VALUES('l','agency-auth-test','PRICE','Fiyat')",
    ].map((sql) => f.db.prepare(sql)),
  );
  customerId = (
    await data<{ id: string }>(
      await post('customers', { type: 'INDIVIDUAL', firstName: 'Deneme', lastName: 'Vade' }),
      201,
    )
  ).id;
}, 150000);
afterAll(async () => {
  await f?.mf.dispose();
});
function payload(label: string, day = '2026-01-10') {
  return {
    context: 'NEW_BUSINESS',
    branchId: 'b',
    cycleDate: day,
    dateBasis: 'KNOWN_END_DATE',
    tracking: { label, insurerId: 'i' },
    followup: { dueAt: day + 'T06:00:00.000Z' },
  };
}
const path = () => 'customers/' + customerId + '/sales-cases';
it('shares upcoming and overdue dates with no policy or private task, rejects duplicates and keeps different risks', async () => {
  const key = crypto.randomUUID(),
    a = payload('Ev A');
  const created = await data<SalesCommandResult>(await post(path(), a, key), 201);
  expect(await data(await post(path(), a, key), 201)).toEqual(created);
  expect((await post(path(), payload('ev  A'), crypto.randomUUID(), staff)).status).toBe(409);
  expect((await post(path(), { ...a, tracking: { vehicleId: 'other' } })).status).toBe(400);
  expect((await post(path(), { ...a, tracking: { insurerId: 'unknown' } })).status).toBe(400);
  expect((await post(path(), { ...a, branchId: 'h' }, crypto.randomUUID(), staff)).status).not.toBe(
    201,
  );
  const b = payload('Ev B', '2099-02-10');
  await data(await post(path(), b), 201);
  const due = await list('due&q=Deneme', staff);
  expect(due.items).toHaveLength(1);
  expect(due.items[0]).toMatchObject({
    trackingLabel: 'Ev A',
    cycleDate: a.cycleDate,
    external: 1,
    policyNumber: null,
  });
  expect(JSON.stringify(due)).not.toMatch(/dueAt|taskId|assignee|notes|phone|grossPremium/);
  expect((await list('external', foreign)).items).toEqual([]);
  const all = await list('external&limit=1');
  expect(all.nextCursor).toBeTruthy();
  const second = await list('external&limit=1&cursor=' + encodeURIComponent(all.nextCursor!));
  expect(second.items[0]?.trackingLabel).toBe('Ev B');
  expect(await f.db.prepare('SELECT count(*) n FROM policies').first('n')).toBe(0);
});
it('retains the same vehicle for the next year and closes only the selected case on issuance', async () => {
  const other = await data<SalesCommandResult>(await post(path(), payload('Yazlık')), 201);
  const car = await data<{ id: string }>(
    await post('customers/' + customerId + '/vehicles', {
      expectedVersion: 1,
      details: { plate: '34 ABC 233' },
      status: 'ACTIVE',
    }),
    201,
  );
  const b = { ...payload('Araç'), tracking: { vehicleId: car.id, insurerId: 'i' } };
  const created = await data<SalesCommandResult>(await post(path(), b), 201);
  expect((await list('due&q=34ABC233')).items[0]?.plate).toBe('34 ABC 233');
  const command = {
    expectedCaseVersion: 1,
    expectedTaskVersion: 1,
    expectedTaskId: created.taskId,
    lossReasonId: 'l',
    notes: null,
    nextCycle: {
      mode: 'FOLLOW_UP',
      cycleDate: '2028-02-29',
      dateBasis: 'KNOWN_END_DATE',
      dueAt: '2028-01-30T06:00:00.000Z',
    },
  };
  const { followup } = await data<{ followup: SalesCommandResult }>(
    await post('sales-cases/' + created.caseId + '/close-lost', command),
  );
  const matches = await list('external&q=34ABC233');
  expect(matches.items).toHaveLength(1);
  expect(matches.items[0]).toMatchObject({
    id: followup.caseId,
    cycleDate: '2028-02-29',
    plate: '34 ABC 233',
  });
  const result = await data<{ policyId: string }>(
    await post('sales-cases/' + followup.caseId + '/issue-policy', {
      expectedCaseVersion: 1,
      expectedTaskVersion: 1,
      expectedTaskId: followup.taskId,
      source: { kind: 'NO_QUOTE', reason: 'Doğrudan poliçe kaydı' },
      result: {
        kind: 'CREATE_POLICY',
        policy: {
          customerId,
          insurerId: 'i',
          productId: 'pr',
          branchId: 'b',
          paymentMethodId: 'pay',
          policyNumber: 'TEST-TRACK-1',
          startDate: '2028-02-29',
          endDate: '2029-02-28',
          grossPremium: '123.45',
          currency: 'TRY',
          installmentCount: null,
        },
      },
    }),
    201,
  );
  expect(
    await f.db
      .prepare('SELECT vehicle_id FROM policy_vehicle_snapshots WHERE policy_id=?')
      .bind(result.policyId)
      .first('vehicle_id'),
  ).toBe(car.id);
  expect((await list('external&q=34ABC233')).items).toEqual([]);
  expect((await list('external&q=Yazlık')).items[0]?.id).toBe(other.caseId);
});
it('accepts only one simultaneous tracking request and respects the exact call day for unknown expiries', async () => {
  const manual = { ...payload('Daire', '2032-11-12'), dateBasis: 'MANUAL' };
  const replies = await Promise.all(
    [owner, staff].map((cookie) => post(path(), manual, crypto.randomUUID(), cookie)),
  );
  expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
  const day = vi.spyOn(profile, 'istanbulToday');
  try {
    const inbox = async (cookie = staff, params = '') =>
      (
        await data<{ tracking: TrackingPage['items'] }>(
          await f.request('/api/renewals?inbox=1' + params, 'GET', cookie),
        )
      ).tracking;
    day.mockReturnValue('2032-11-11');
    expect((await inbox()).some((r) => r.trackingLabel === 'Daire')).toBe(false);
    expect(await inbox(staff, '&q=Daire')).toMatchObject([
      { trackingLabel: 'Daire', manualDay: 1 },
    ]);
    expect(await inbox(foreign, '&q=Daire')).toEqual([]);
    expect((await list('due&q=Daire')).items).toEqual([]);
    for (const current of ['2032-11-12', '2032-12-13']) {
      day.mockReturnValue(current);
      expect((await inbox()).filter((r) => r.trackingLabel === 'Daire')).toMatchObject([
        { trackingLabel: 'Daire', manualDay: 1 },
      ]);
      expect((await list('due&q=Daire', staff)).items).toMatchObject([
        { trackingLabel: 'Daire', manualDay: 1 },
      ]);
    }
  } finally {
    day.mockRestore();
  }
});

it('keeps a case with no shared date visible and never substitutes another worker’s private reminder', async () => {
  const hidden = '2098-01-04T06:00:00.000Z';
  const created = await data<SalesCommandResult>(
    await post(path(), {
      context: 'NEW_BUSINESS',
      branchId: 'b',
      cycleDate: null,
      dateBasis: 'MANUAL',
      followup: { dueAt: hidden },
      confirmSimilar: true,
    }),
    201,
  );
  const read = async (params: string) =>
    data<{ tracking: TrackingPage['items']; nextCursor: string | null }>(
      await f.request('/api/renewals?inbox=1&customerId=' + customerId + params, 'GET', staff),
    );
  const all = await read('');
  expect(all.tracking.filter((entry) => entry.id === created.caseId)).toMatchObject([
    { cycleDate: null, origin: 'CASE', canResolve: 1, canCorrectDate: 1 },
  ]);
  expect(JSON.stringify(all)).not.toContain(hidden);
  const endpoint = 'sales-cases/' + created.caseId + '/followup';
  const state = () => f.db.prepare('SELECT * FROM tasks WHERE id=?').bind(created.taskId).first();
  const before = await state();
  const key = crypto.randomUUID(),
    command = { expectedCaseVersion: 1, sharedDate: '2030-01-03', dateBasis: 'KNOWN_END_DATE' };
  const result = await data<SalesCommandResult>(await post(endpoint, command, key, staff));
  expect(result.caseVersion).toBe(2);
  expect(await data(await post(endpoint, command, key, staff))).toEqual(result);
  expect((await post(endpoint, { ...command, sharedDate: '2032-01-01' })).status).toBe(409);
  expect(
    (await post(endpoint, { ...command, expectedCaseVersion: 2, sharedDate: '2030-02-30' })).status,
  ).toBe(400);
  expect(
    (await read('&q=Deneme')).tracking.find((item) => item.id === created.caseId),
  ).toMatchObject({ caseVersion: 2, cycleDate: command.sharedDate, dateBasis: 'KNOWN_END_DATE' });
  const next = {
    ...command,
    expectedCaseVersion: 2,
    sharedDate: '2032-06-16',
    dateBasis: 'MANUAL',
  };
  const race = await Promise.all(
    [staff, owner].map((cookie) => post(endpoint, next, crypto.randomUUID(), cookie)),
  );
  expect(race.map((x) => x.status).sort()).toEqual([200, 409]);
  expect(await state()).toEqual(before);
  expect(
    await data(await f.request('/api/sales-cases/' + created.caseId, 'GET', owner)),
  ).toMatchObject({ version: 3, cycleDate: next.sharedDate, dateBasis: 'MANUAL' });
  const query = async (sql: string) => (await f.db.prepare(sql).all()).results;
  await verifySalesRecovery(query);
  await verifySalesLossRecovery(query);
  const first = await read('&limit=1');
  if (first.nextCursor) {
    const changed = await f.request(
      '/api/renewals?inbox=1&limit=1&q=Deneme&cursor=' + encodeURIComponent(first.nextCursor),
      'GET',
      staff,
    );
    expect(changed.status).toBe(400);
  }
});
