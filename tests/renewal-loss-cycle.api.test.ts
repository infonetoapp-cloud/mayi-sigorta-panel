import { verifySalesRecovery } from '../scripts/recovery/sales-data-proof';
import { verifySalesLossRecovery } from '../scripts/recovery/sales-loss-proof';
// @vitest-environment node
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as profile from '../src/shared/customer-profile';
import { localAuthFixture } from './support/local-auth-fixture';
import type { RenewalLostResult } from '../src/server/renewals/commands';
import type { SalesLossResult } from '../src/shared/sales-loss';
let f: Awaited<ReturnType<typeof localAuthFixture>>;
const cookies: Record<string, string> = {};
beforeAll(async () => {
  f = await localAuthFixture();
  for (const who of ['cycle-owner', 'cycle-staff', 'cycle-other']) {
    await f.seed(who, who === 'cycle-staff' ? 'MEMBER' : 'OWNER');
    cookies[who] = (await f.session(who)).cookie;
  }
  for (const [code, scope] of [
    ['customer.read', 'AGENCY'],
    ['policy.read', 'AGENCY'],
    ['renewal.read', 'AGENCY'],
    ['renewal.close_lost', 'AGENCY'],
    ['task.read', 'AGENCY'],
    ['task.update', 'AGENCY'],
    ['task.create', 'UNSCOPED'],
    ['quote.read', 'AGENCY'],
    ['quote.manage', 'AGENCY'],
  ])
    await f.db
      .prepare(
        'INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,?)',
      )
      .bind(crypto.randomUUID(), 'membership-cycle-staff', code, scope)
      .run();
  await f.db.batch([
    f.db.prepare(
      "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id) VALUES('cycle-c','agency-auth-test','INDIVIDUAL','Dönem Müşterisi','Dönem','Müşterisi','membership-cycle-owner')",
    ),
    f.db.prepare(
      "INSERT INTO insurers(id,agency_id,code,name) VALUES('cycle-i','agency-auth-test','CYCLE','Anadolu Sigorta')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_branches(id,agency_id,code,name) VALUES('cycle-b','agency-auth-test','CYCLE','Kasko')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('cycle-p','agency-auth-test','cycle-i','cycle-b','CYCLE','Kasko')",
    ),
    f.db.prepare(
      "INSERT INTO payment_methods(id,agency_id,code,name) VALUES('cycle-pay','agency-auth-test','CYCLE','Nakit')",
    ),
    f.db.prepare(
      "INSERT INTO loss_reasons(id,agency_id,code,name) VALUES('cycle-loss','agency-auth-test','PRICE','Fiyat uygun bulunmadı')",
    ),
  ]);
}, 180000);
afterAll(async () => {
  await f?.mf.dispose();
});
async function post(url: string, body: unknown, key = crypto.randomUUID(), who = 'cycle-owner') {
  return f.request(url, 'POST', cookies[who], body, await f.csrf(cookies[who]!), {
    'idempotency-key': key,
  });
}
async function data<T>(r: Response, status = 200) {
  expect(r.status, await r.clone().text()).toBe(status);
  return ((await r.json()) as { data: T }).data;
}
async function create(who = 'cycle-owner', legacy = false) {
  const p = crypto.randomUUID(),
    r = crypto.randomUUID(),
    t = crypto.randomUUID();
  await f.db.batch([
    f.db
      .prepare(
        "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'agency-auth-test','cycle-c','cycle-i','cycle-p','cycle-b','cycle-pay',?,?,?,'2026-01-01','2027-01-20',12345,'TRY')",
      )
      .bind(p, 'membership-' + who, p, p.replaceAll('-', '').toUpperCase()),
    f.db
      .prepare(
        "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES(?,'agency-auth-test',?,?)",
      )
      .bind(r, p, 'membership-' + who),
    f.db
      .prepare(
        "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind) VALUES(?,'agency-auth-test','cycle-c',?,'RENEWAL_FOLLOWUP','Yenileme','2027-01-10T06:00:00.000Z',?,'SYSTEM')",
      )
      .bind(t, r, 'membership-' + who),
  ]);
  if (legacy) return { renewalId: r, taskId: t, caseId: '', policyId: p };
  const c = await data<{ caseId: string }>(
    await post(
      '/api/customers/cycle-c/sales-cases',
      {
        context: 'RENEWAL',
        renewalId: r,
        expectedVersion: 1,
        expectedPrimaryTaskId: t,
        expectedPrimaryTaskVersion: 1,
      },
      crypto.randomUUID(),
      who,
    ),
    201,
  );
  return { renewalId: r, taskId: t, caseId: c.caseId, policyId: p };
}
function body(s: { taskId: string; caseId: string }) {
  return {
    expectedPrimaryTaskId: s.taskId,
    expectedRenewalVersion: 1,
    expectedTaskVersion: 1,
    lossReasonId: 'cycle-loss',
    lossReasonNotes: null,
    salesCycle: {
      caseId: s.caseId,
      expectedCaseVersion: 1,
      notes: null as string | null,
      nextCycle: {
        mode: 'FOLLOW_UP' as const,
        cycleDate: '2028-02-29',
        dateBasis: 'KNOWN_END_DATE' as const,
        dueAt: '2028-01-30T06:00:00.000Z',
      },
    },
  };
}
const url = (s: { renewalId: string }) => `/api/renewals/${s.renewalId}/close-lost`;
async function counts() {
  return f.db
    .prepare(
      'SELECT (SELECT count(*) FROM sales_cases) cases,(SELECT count(*) FROM tasks) tasks,(SELECT count(*) FROM sales_case_result_revisions) results,(SELECT count(*) FROM operation_receipts) receipts',
    )
    .first();
}
it('atomically closes the actual renewal/primary Task and links an empty successor without copying renewal state', async () => {
  const s = await create(),
    b = body(s),
    key = crypto.randomUUID(),
    r = await data<RenewalLostResult>(await post(url(s), b, key));
  expect(r).toMatchObject({
    renewalId: s.renewalId,
    state: 'LOST',
    primaryTaskId: s.taskId,
    renewalVersion: 2,
    taskVersion: 2,
    salesCycle: { caseId: s.caseId, caseVersion: 2, taskId: s.taskId, taskVersion: 2 },
  });
  expect(
    await f.db
      .prepare('SELECT result,active_task_id,current_result_id FROM sales_cases WHERE id=?')
      .bind(s.caseId)
      .first(),
  ).toEqual({
    result: null,
    active_task_id: null,
    current_result_id: r.salesCycle!.resultRevisionId,
  });
  expect(
    await f.db
      .prepare(
        'SELECT predecessor_case_id,origin_result_revision_id,result FROM sales_cases WHERE id=?',
      )
      .bind(r.salesCycle!.followup!.caseId)
      .first(),
  ).toEqual({
    predecessor_case_id: s.caseId,
    origin_result_revision_id: r.salesCycle!.resultRevisionId,
    result: 'OPEN',
  });
  expect(
    await f.db
      .prepare(
        'SELECT kind,renewal_id,policy_id,status,assignee_membership_id,due_at FROM tasks WHERE id=?',
      )
      .bind(r.salesCycle!.followup!.taskId)
      .first(),
  ).toEqual({
    kind: 'GENERAL',
    renewal_id: null,
    policy_id: null,
    status: 'OPEN',
    assignee_membership_id: 'membership-cycle-owner',
    due_at: b.salesCycle.nextCycle.dueAt,
  });
  expect(
    await data(
      await f.request(
        `/api/sales-cases/${s.caseId}/loss-operations/${r.salesCycle!.operationId}`,
        'GET',
        cookies['cycle-owner'],
      ),
    ),
  ).toEqual(r.salesCycle);
  expect(
    await data(
      await f.request(
        `/api/sales-cases/${s.caseId}/loss-operations/${r.salesCycle!.operationId}`,
        'GET',
        cookies['cycle-other'],
      ),
    ),
  ).toEqual(r.salesCycle);
  expect(
    (
      await f.request(
        `/api/sales-cases/${s.caseId}/loss-operations/${r.salesCycle!.operationId}`,
        'GET',
        cookies['cycle-staff'],
      )
    ).status,
  ).toBe(404);
  const before = await counts();
  expect(await data(await post(url(s), b, key))).toEqual(r);
  expect(await counts()).toEqual(before);
  expect(
    (await post(url(s), { ...b, salesCycle: { ...b.salesCycle, notes: 'Farklı' } }, key)).status,
  ).toBe(409);
  expect(
    await data(
      await f.request(`/api/sales-cases/${s.caseId}/loss-result`, 'GET', cookies['cycle-staff']),
    ),
  ).toMatchObject({ followupCaseId: r.salesCycle!.followup!.caseId });
});
it('rolls back both domains when the final renewal audit fails', async () => {
  const s = await create(),
    before = await counts();
  await f.db
    .prepare(
      "CREATE TRIGGER cycle_audit_fail BEFORE INSERT ON audit_events WHEN NEW.action='renewal.closed_lost' BEGIN SELECT RAISE(ABORT,'TEST_AUDIT_FAILURE'); END",
    )
    .run();
  try {
    expect((await post(url(s), body(s))).status).toBe(500);
  } finally {
    await f.db.prepare('DROP TRIGGER cycle_audit_fail').run();
  }
  expect(await counts()).toEqual(before);
  expect(
    await f.db
      .prepare('SELECT state,version FROM renewal_opportunities WHERE id=?')
      .bind(s.renewalId)
      .first(),
  ).toEqual({ state: 'CONTACT_PENDING', version: 1 });
  expect(
    await f.db.prepare('SELECT status,version FROM tasks WHERE id=?').bind(s.taskId).first(),
  ).toEqual({ status: 'OPEN', version: 1 });
});

it('lists the archived outcome and only shows a successor to its assigned reader', async () => {
  const s = await create('cycle-staff');
  const command = body(s);
  const before = await counts();
  const sameDay = {
    ...command,
    salesCycle: {
      ...command.salesCycle,
      nextCycle: { ...command.salesCycle.nextCycle, dueAt: '2028-02-28T21:00:00.000Z' },
    },
  };
  const lateReminder = await post(url(s), sameDay, crypto.randomUUID(), 'cycle-staff');
  expect(lateReminder.status).toBe(400);
  expect(await lateReminder.json()).toMatchObject({ error: { code: 'NEXT_CYCLE_DATE_INVALID' } });
  expect(await counts()).toEqual(before);
  const result = await data<RenewalLostResult>(
    await post(url(s), command, crypto.randomUUID(), 'cycle-staff'),
  );
  const readList = async (view: string, who = 'cycle-staff') =>
    data<{ items: { id: string; nextFollowup?: { caseId: string; dueAt: string } }[] }>(
      await f.request('/api/renewals?view=' + view, 'GET', cookies[who]),
    );
  expect((await readList('OPEN')).items.some((item) => item.id === s.renewalId)).toBe(false);
  expect((await readList('LOST')).items.find((item) => item.id === s.renewalId)).toMatchObject({
    state: 'LOST',
  });
  expect(
    (await readList('NEXT&from=2028-01-30&to=2028-01-30')).items.find(
      (item) => item.id === s.renewalId,
    ),
  ).toMatchObject({
    nextFollowup: {
      caseId: result.salesCycle?.followup?.caseId,
      dueAt: command.salesCycle.nextCycle.dueAt,
    },
  });
  expect(
    (await readList('NEXT', 'cycle-other')).items.some((item) => item.id === s.renewalId),
  ).toBe(false);
});

async function firstLoss(who = 'cycle-staff') {
  const s = await create(who);
  const closed = await data<RenewalLostResult>(
    await post(url(s), body(s), crypto.randomUUID(), who),
  );
  return { ...s, next: closed.salesCycle!.followup! };
}
type Followup = NonNullable<SalesLossResult['followup']>;
function loseAgain(
  task: Omit<Followup, 'caseVersion'> & { caseVersion: number },
  year: number,
  dueAt = `${year}-01-29T06:00:00.000Z`,
  key = crypto.randomUUID(),
) {
  return post(
    `/api/sales-cases/${task.caseId}/close-lost`,
    {
      expectedCaseVersion: task.caseVersion,
      expectedTaskId: task.taskId,
      expectedTaskVersion: task.taskVersion,
      lossReasonId: 'cycle-loss',
      notes: null,
      nextCycle: {
        mode: 'FOLLOW_UP',
        cycleDate: `${year}-02-28`,
        dateBasis: 'KNOWN_END_DATE',
        dueAt,
      },
    },
    key,
    'cycle-staff',
  );
}
async function listNext(filters = '', who = 'cycle-staff') {
  return data<{
    items: { id: string; nextFollowup: { caseId: string; dueAt: string } }[];
    nextCursor: string | null;
  }>(await f.request('/api/renewals?view=NEXT' + filters, 'GET', cookies[who]));
}
async function portfolio(filters = '', who = 'cycle-owner') {
  return data<{
    items: { id: string; opportunity: { caseId: string; cycleDate: string | null } }[];
    nextCursor: string | null;
  }>(await f.request('/api/renewals?view=PORTFOLIO' + filters, 'GET', cookies[who]));
}
it('shares the current opportunity by expiry without disclosing private scheduling or crossing record scopes', async () => {
  await f.seed('cycle-colleague');
  await f.seed('cycle-foreign', 'OWNER', false, 'cycle-foreign-agency');
  for (const permission of ['customer.read', 'policy.read', 'renewal.read', 'quote.read']) {
    await f.db
      .prepare(
        "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,'membership-cycle-colleague',?,'AGENCY')",
      )
      .bind(crypto.randomUUID(), permission)
      .run();
  }
  for (const who of ['cycle-colleague', 'cycle-foreign'])
    cookies[who] = (await f.session(who)).cookie;
  const s = await firstLoss();
  const current = (await data<SalesLossResult>(await loseAgain(s.next, 2031))).followup!;
  const q = '&q=' + s.policyId;
  const day = vi.spyOn(profile, 'istanbulToday');
  try {
    const due = async () =>
      data<{ items: { id: string }[] }>(
        await f.request('/api/sales-cases?tracking=due' + q, 'GET', cookies['cycle-colleague']),
      );
    day.mockReturnValue('2031-01-28');
    expect((await due()).items).toEqual([]);
    for (const today of ['2031-01-29', '2031-02-28', '2031-03-12']) {
      day.mockReturnValue(today);
      const upcoming = await due();
      expect(upcoming.items).toMatchObject([
        { id: current.caseId, external: 0, cycleDate: '2031-02-28' },
      ]);
      expect(JSON.stringify(upcoming)).not.toMatch(/dueAt|taskId|assignee|notes|phone/);
    }
  } finally {
    day.mockRestore();
  }
  for (const who of ['cycle-colleague', 'cycle-owner', 'cycle-staff']) {
    const result = await portfolio(q + '&from=2031-02-28&to=2031-02-28', who);
    expect(result.items).toMatchObject([
      {
        id: s.renewalId,
        opportunity: {
          caseId: current.caseId,
          cycleDate: '2031-02-28',
          dateBasis: 'KNOWN_END_DATE',
        },
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/dueAt|followup|taskId|assignee|notes|phone/i);
    expect(JSON.stringify(result)).not.toContain(current.taskId);
    expect((await portfolio(q + '&to=2031-01-30', who)).items).toEqual([]);
  }
  expect((await portfolio(q, 'cycle-foreign')).items).toEqual([]);
  expect((await listNext(q, 'cycle-colleague')).items).toEqual([]);
  expect((await listNext(q, 'cycle-owner')).items).toEqual([]);
  expect((await listNext(q)).items).toHaveLength(1);
  expect(
    (
      await f.request(
        '/api/sales-cases/' + current.caseId + '/task',
        'GET',
        cookies['cycle-colleague'],
      )
    ).status,
  ).toBe(404);
  await f.db
    .prepare(
      "UPDATE membership_permissions SET scope='ASSIGNED' WHERE membership_id='membership-cycle-colleague' AND permission_code='quote.read'",
    )
    .run();
  expect((await portfolio(q, 'cycle-colleague')).items).toEqual([]);
  await f.db
    .prepare(
      "DELETE FROM membership_permissions WHERE membership_id='membership-cycle-colleague' AND permission_code='quote.read'",
    )
    .run();
  expect((await portfolio(q, 'cycle-colleague')).items).toEqual([]);
});

it('keeps only the latest assigned follow-up visible through five lost periods with its full history', async () => {
  const s = await firstLoss();
  let next = s.next;
  const history: string[] = [s.taskId];
  for (let year = 2028; year <= 2032; year++) {
    if (year > 2028) {
      history.push(next.taskId);
      const key = crypto.randomUUID();
      const closed = await data<SalesLossResult>(await loseAgain(next, year, undefined, key));
      expect(await data(await loseAgain(next, year, undefined, key))).toEqual(closed);
      next = closed.followup!;
    }
    const found = (await listNext()).items.filter((i) => i.id === s.renewalId);
    expect(found).toMatchObject([
      {
        nextFollowup: {
          caseId: next.caseId,
          dueAt: next.dueAt,
          cycleDate: next.cycleDate,
          dateBasis: 'KNOWN_END_DATE',
        },
      },
    ]);
    expect((await listNext('', 'cycle-other')).items.some((i) => i.id === s.renewalId)).toBe(false);
    expect(
      (await f.request('/api/sales-cases/' + next.caseId, 'GET', cookies['cycle-staff'])).status,
    ).toBe(200);
  }
  expect(new Set([...history, next.taskId]).size).toBe(6);
  for (const id of history)
    expect(await f.db.prepare('SELECT status FROM tasks WHERE id=?').bind(id).first()).toEqual({
      status: 'COMPLETED',
    });
  expect(
    (
      await listNext('&from=2032-01-29&to=2032-01-29&q=' + s.policyId.replaceAll('-', ''))
    ).items.map((i) => i.id),
  ).toEqual([s.renewalId]);
  expect((await listNext('&to=2031-12-31')).items.some((i) => i.id === s.renewalId)).toBe(false);
});
it('rejects follow-ups on or after the next Istanbul expiry without closing the current case', async () => {
  const s = await firstLoss();
  const before = await counts();
  for (const due of ['2029-02-27T21:00:00.000Z', '2029-03-01T06:00:00.000Z']) {
    const result = await loseAgain(s.next, 2029, due);
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: { code: 'NEXT_CYCLE_DATE_INVALID' } });
    expect(await counts()).toEqual(before);
  }
  await data(await loseAgain(s.next, 2029, '2029-02-27T20:59:59.000Z'));
});

it('restores the correct period after a correction and protects its remaining pre-expiry window', async () => {
  const s = await firstLoss();
  const base = '/api/sales-cases/' + s.next.caseId;
  const call = (path: string, payload: unknown) =>
    post(base + path, payload, crypto.randomUUID(), 'cycle-staff');
  const late = '2028-02-28T21:00:00.000Z';
  const rejected = await call('/followup', {
    expectedCaseVersion: 1,
    expectedTaskId: s.next.taskId,
    expectedTaskVersion: 1,
    dueAt: late,
    reasonCode: 'CALL_AGAIN',
    notes: null,
  });
  expect(rejected.status).toBe(400);
  const closed = await data<SalesLossResult>(await loseAgain(s.next, 2029));
  const child = closed.followup!;
  const reopen = {
    expectedCaseVersion: closed.caseVersion,
    expectedResultRevisionId: closed.resultRevisionId,
    expectedTaskId: closed.taskId,
    expectedTaskVersion: closed.taskVersion,
    expectedSuccessor: {
      caseId: child.caseId,
      caseVersion: 1,
      taskId: child.taskId,
      taskVersion: 1,
    },
    replacementDueAt: late,
    reasonCode: 'WRONG_OUTCOME',
    notes: 'Yanlış sonuç seçildi.',
  };
  expect((await call('/reopen', reopen)).status).toBe(400);
  const due = '2028-02-14T06:00:00.000Z';
  await data(await call('/reopen', { ...reopen, replacementDueAt: due }));
  expect((await listNext()).items.filter((i) => i.id === s.renewalId)).toMatchObject([
    { nextFollowup: { caseId: s.next.caseId, dueAt: due } },
  ]);
});
it('paginates equal reminders by renewal id and does not accept a cursor with different filters', async () => {
  const day = '2033-01-30';
  const q = '&from=' + day + '&to=' + day;
  const ids = [];
  for (let i = 0; i < 21; i++) {
    const s = await firstLoss();
    await data(await loseAgain(s.next, 2033, '2033-01-29T21:00:00.000Z'));
    ids.push(s.renewalId);
  }
  const first = await listNext(q);
  expect(first.items).toHaveLength(20);
  expect(first.nextCursor).toBeTruthy();
  const cursor = '&cursor=' + encodeURIComponent(first.nextCursor!);
  const second = await listNext(q + cursor);
  expect([...first.items, ...second.items].map((i) => i.id)).toEqual(ids.sort());
  expect(second.nextCursor).toBeNull();
  const range = '&from=2033-02-28&to=2033-02-28';
  const shared = await portfolio(range);
  expect(shared.items).toHaveLength(20);
  const nextPage = '&cursor=' + encodeURIComponent(shared.nextCursor!);
  const rest = await portfolio(range + nextPage);
  expect([...shared.items, ...rest.items].map((i) => i.id)).toEqual(ids.sort());
  expect(
    (await f.request('/api/renewals?view=NEXT' + range + nextPage, 'GET', cookies['cycle-owner']))
      .status,
  ).toBe(400);
  expect(
    (
      await f.request(
        '/api/renewals?view=PORTFOLIO' + range + nextPage,
        'GET',
        cookies['cycle-staff'],
      )
    ).status,
  ).toBe(400);
  expect(
    (await f.request('/api/renewals?view=NEXT' + cursor, 'GET', cookies['cycle-staff'])).status,
  ).toBe(400);
});
it('checks the original risk in later periods and suppresses only the covered vehicle across both queues', async () => {
  const a = await firstLoss(),
    b = await firstLoss();
  const attach = async (policyId: string, vehicleId: string, plate: string) => {
    const details = JSON.stringify({ plate });
    await f.db
      .prepare(
        "INSERT OR IGNORE INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate) VALUES(?,'agency-auth-test','cycle-c',?,?)",
      )
      .bind(vehicleId, details, plate)
      .run();
    await f.db
      .prepare(
        "INSERT INTO policy_vehicle_snapshots(policy_id,agency_id,customer_id,vehicle_id,vehicle_version,details_json) VALUES(?,'agency-auth-test','cycle-c',?,1,?)",
      )
      .bind(policyId, vehicleId, details)
      .run();
  };
  await attach(a.policyId, 'vehicle-a', '34CAA111');
  await attach(b.policyId, 'vehicle-b', '34CBB222');
  const active = (await data<SalesLossResult>(await loseAgain(a.next, 2029))).followup!;
  const other = (await data<SalesLossResult>(await loseAgain(b.next, 2029))).followup!;
  const queue = async () => {
    const res = await f.request(
      '/api/tasks/today?unified=true&limit=50',
      'GET',
      cookies['cycle-staff'],
    );
    expect(res.status).toBe(200);
    return res.text();
  };
  expect(await queue()).toContain(active.taskId);
  const upcoming = async () =>
    (
      await data<{ summary: { upcoming: number } }>(
        await f.request('/api/tasks/statistics?view=team', 'GET', cookies['cycle-owner']),
      )
    ).summary.upcoming;
  const pending = await upcoming();
  const replacement = crypto.randomUUID();
  await f.db
    .prepare(
      "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'agency-auth-test','cycle-c','cycle-i','cycle-p','cycle-b','cycle-pay','membership-cycle-owner',?,?,'2029-02-28','2030-02-28',12345,'TRY')",
    )
    .bind(replacement, replacement, replacement)
    .run();
  // A matching customer, period and branch without a vehicle cannot retire either follow-up.
  const unresolved = (await listNext()).items.map((i) => i.nextFollowup.caseId);
  expect(unresolved).toEqual(expect.arrayContaining([active.caseId, other.caseId]));
  expect(await upcoming()).toBe(pending);
  await f.db
    .prepare(
      "UPDATE insurance_branches SET supports_vehicle_details=1,version=version+1 WHERE id='cycle-b' AND supports_vehicle_details=0",
    )
    .run();
  const owner = cookies['cycle-owner']!;
  const repair = await f.request(
    '/api/policies/' + replacement + '/vehicle',
    'PUT',
    owner,
    { expectedVersion: 1, vehicleId: 'vehicle-a', vehicleVersion: 1 },
    await f.csrf(owner),
    { 'idempotency-key': crypto.randomUUID() },
  );
  expect(repair.status).toBe(200);
  const cases = (await listNext()).items.map((i) => i.nextFollowup.caseId);
  expect(cases).not.toContain(active.caseId);
  expect(cases).toContain(other.caseId);
  const shared = (await portfolio('&from=2029-02-28&to=2029-02-28')).items.map(
    (i) => i.opportunity.caseId,
  );
  expect(shared).not.toContain(active.caseId);
  expect(shared).toContain(other.caseId);
  const tasks = await queue();
  expect(tasks).not.toContain(active.taskId);
  expect(tasks).toContain(other.taskId);
  expect(await upcoming()).toBe(pending - 1);
  const before = await counts();
  const duplicate = await loseAgain(active, 2030);
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({ error: { code: 'NEXT_CYCLE_ALREADY_COVERED' } });
  expect(await counts()).toEqual(before);
});

it('does not open a duplicate successor when the same vehicle already has next-period coverage', async () => {
  const s = await create();
  const replacement = crypto.randomUUID();
  const details = JSON.stringify({ plate: '34 TK 1234' });
  await f.db.batch([
    f.db
      .prepare(
        "INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate) VALUES('cycle-vehicle','agency-auth-test','cycle-c',?,'34TK1234')",
      )
      .bind(details),
    f.db
      .prepare(
        "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'agency-auth-test','cycle-c','cycle-i','cycle-p','cycle-b','cycle-pay','membership-cycle-owner',?,?,'2027-01-20','2028-03-01',12345,'TRY')",
      )
      .bind(replacement, replacement, replacement),
    ...[s.policyId, replacement].map((policyId) =>
      f.db
        .prepare(
          "INSERT INTO policy_vehicle_snapshots(policy_id,agency_id,customer_id,vehicle_id,vehicle_version,details_json) VALUES(?,'agency-auth-test','cycle-c','cycle-vehicle',1,?)",
        )
        .bind(policyId, details),
    ),
  ]);
  const before = await counts();
  const response = await post(url(s), body(s));
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'NEXT_CYCLE_ALREADY_COVERED' } });
  expect(await counts()).toEqual(before);
});
it('corrects a shared successor date across both views, then carries forward only the new period', async () => {
  const s = await firstLoss(),
    q = '&q=' + s.policyId;
  const corrected = await data<{ caseVersion: number; taskVersion: number }>(
    await post('/api/sales-cases/' + s.next.caseId + '/followup', {
      expectedCaseVersion: s.next.caseVersion,
      sharedDate: '2028-03-12',
      dateBasis: 'KNOWN_END_DATE',
    }),
  );
  expect(corrected.taskVersion).toBe(s.next.taskVersion);
  expect((await portfolio(q)).items).toMatchObject([
    { opportunity: { caseId: s.next.caseId, cycleDate: '2028-03-12' } },
  ]);
  expect((await listNext(q)).items).toMatchObject([
    { nextFollowup: { caseId: s.next.caseId, cycleDate: '2028-03-12', dueAt: s.next.dueAt } },
  ]);
  const result = await data<SalesLossResult>(
    await loseAgain({ ...s.next, caseVersion: corrected.caseVersion }, 2029),
  );
  expect((await portfolio(q)).items).toMatchObject([
    { opportunity: { caseId: result.followup!.caseId, cycleDate: '2029-02-28' } },
  ]);
});
it('rejects stale case versions, cross-case identity and invalid next dates without partial closure', async () => {
  const s = await create(),
    other = await create(),
    b = body(s),
    before = await counts();
  for (const bad of [
    { ...b, salesCycle: { ...b.salesCycle, expectedCaseVersion: 9 } },
    { ...b, salesCycle: { ...b.salesCycle, caseId: other.caseId } },
    {
      ...b,
      salesCycle: {
        ...b.salesCycle,
        nextCycle: { ...b.salesCycle.nextCycle, dueAt: '2020-01-01T06:00:00.000Z' },
      },
    },
  ])
    expect([400, 404, 409]).toContain((await post(url(s), bad)).status);
  expect(
    (await post(url(s), { ...b, expectedTaskVersion: 9 }, crypto.randomUUID(), 'cycle-staff'))
      .status,
  ).toBe(409);
  expect(await counts()).toEqual(before);
});
it('allows an agency-authorized colleague to select a current reason and close without taking assignment', async () => {
  const s = await create();
  const context = await data(
    await f.request(
      `/api/renewals/${s.renewalId}/cycle-context?mode=close`,
      'GET',
      cookies['cycle-staff'],
    ),
  );
  expect(context).toMatchObject({
    taskId: s.taskId,
    lossReasons: [{ id: 'cycle-loss', status: 'ACTIVE', version: 1 }],
    salesCycle: { caseId: s.caseId, canCreateFollowup: true },
  });
  const stale = await post(
    url(s),
    { ...body(s), expectedLossReasonVersion: 2 },
    crypto.randomUUID(),
    'cycle-staff',
  );
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: 'LOSS_REASON_VERSION_CONFLICT' } });

  const b = { ...body(s), expectedLossReasonVersion: 1 };
  const key = crypto.randomUUID();
  const result = await data<RenewalLostResult>(await post(url(s), b, key, 'cycle-staff'));
  const proof = await data(
    await f.request(
      `/api/sales-cases/${s.caseId}/loss-operations/${result.salesCycle!.operationId}`,
      'GET',
      cookies['cycle-staff'],
    ),
  );
  expect(proof).toEqual(result.salesCycle);
  expect(await data(await post(url(s), b, key, 'cycle-staff'))).toEqual(result);
  expect(
    await f.db
      .prepare(
        'SELECT status, assignee_membership_id, completed_by_membership_id FROM tasks WHERE id=?',
      )
      .bind(s.taskId)
      .first(),
  ).toEqual({
    status: 'COMPLETED',
    assignee_membership_id: 'membership-cycle-owner',
    completed_by_membership_id: 'membership-cycle-staff',
  });
});

it('permits an explicit documented exception without task.create and keeps that separate from legacy OTHER-note rules', async () => {
  const s = await create('cycle-staff'),
    b = body(s);
  await f.db
    .prepare(
      "DELETE FROM membership_permissions WHERE membership_id='membership-cycle-staff' AND permission_code='task.create'",
    )
    .run();
  expect((await post(url(s), b, crypto.randomUUID(), 'cycle-staff')).status).toBe(403);
  const r = await data<RenewalLostResult>(
    await post(
      url(s),
      {
        ...b,
        salesCycle: {
          ...b.salesCycle,
          notes: 'Tekrar iletişim istemiyor.',
          nextCycle: { mode: 'NO_FOLLOW_UP', exceptionCode: 'NO_FURTHER_CONTACT' },
        },
      },
      crypto.randomUUID(),
      'cycle-staff',
    ),
  );
  expect(r.salesCycle!.followup).toBeNull();
  expect(
    (
      await data<{ items: unknown[] }>(
        await f.request(
          '/api/sales-cases?tracking=external&q=' + s.policyId,
          'GET',
          cookies['cycle-owner'],
        ),
      )
    ).items,
  ).toEqual([]);
});
it('recovers historic lost policies with no decision, then replaces the estimate with one verified followup', async () => {
  const s = await create('cycle-owner', true);
  const legacy = body(s);
  await data(
    await post(url(s), {
      expectedPrimaryTaskId: legacy.expectedPrimaryTaskId,
      expectedRenewalVersion: 1,
      expectedTaskVersion: 1,
      lossReasonId: legacy.lossReasonId,
      lossReasonNotes: null,
    }),
  );
  const all = async () =>
    data<{ items: { id: string }[] }>(
      await f.request(
        '/api/sales-cases?tracking=customer&customerId=cycle-c&limit=50',
        'GET',
        cookies['cycle-owner'],
      ),
    );
  expect((await all()).items).toContainEqual(
    expect.objectContaining({ id: s.renewalId, origin: 'LEGACY', cycleDate: '2028-01-20' }),
  );
  const command = {
    context: 'NEW_BUSINESS',
    branchId: 'cycle-b',
    cycleDate: '2028-01-25',
    dateBasis: 'KNOWN_END_DATE',
    tracking: { renewalId: s.renewalId },
    followup: { dueAt: '2027-12-26T06:00:00.000Z' },
  };
  const created = await data<{ caseId: string }>(
    await post('/api/customers/cycle-c/sales-cases', command),
    201,
  );
  const rows = (await all()).items;
  expect(rows.some((row) => row.id === s.renewalId)).toBe(false);
  expect(rows).toContainEqual(
    expect.objectContaining({ id: created.caseId, origin: 'RENEWAL', cycleDate: '2028-01-25' }),
  );
  expect((await post('/api/customers/cycle-c/sales-cases', command)).status).toBe(409);
});
it('returns the same successor for identical concurrent requests and admits only one competing result', async () => {
  const s = await create(),
    b = body(s),
    key = crypto.randomUUID();
  const same = await Promise.all([post(url(s), b, key), post(url(s), b, key)]);
  expect(same.map((r) => r.status)).toEqual([200, 200]);
  expect(await data(same[0]!)).toEqual(await data(same[1]!));
  const other = await create(),
    different = await Promise.all([post(url(other), body(other)), post(url(other), body(other))]);
  expect(different.map((r) => r.status).sort()).toEqual([200, 409]);
});
it('prevents reopening a linked cycle without recalling the successor while leaving legacy reopen behavior intact', async () => {
  const s = await create();
  const contextUrl = `/api/renewals/${s.renewalId}/cycle-context`;
  expect(
    await data(await f.request(contextUrl + '?mode=close', 'GET', cookies['cycle-owner'])),
  ).toMatchObject({
    taskId: s.taskId,
    taskVersion: 1,
    renewalVersion: 1,
    salesCycle: { caseId: s.caseId, expectedCaseVersion: 1, canCreateFollowup: true },
  });
  const lostKey = crypto.randomUUID();
  const lost = await data<RenewalLostResult>(await post(url(s), body(s), lostKey));
  const cycle = lost.salesCycle!;

  expect(
    await data(await f.request(contextUrl + '?mode=reopen', 'GET', cookies['cycle-owner'])),
  ).toMatchObject({
    taskId: s.taskId,
    renewalVersion: 2,
    salesCycle: {
      resultRevisionId: cycle.resultRevisionId,
      successorCaseId: cycle.followup!.caseId,
      successorDueAt: cycle.followup!.dueAt,
      canRecall: true,
    },
  });
  expect(
    await data(await f.request(contextUrl + '?mode=reopen', 'GET', cookies['cycle-other'])),
  ).toMatchObject({
    salesCycle: { successorCaseId: null, successorDueAt: null, canRecall: false },
  });
  const reopen = {
    expectedRenewalVersion: 2,
    expectedTaskVersion: 2,
    replacementDueAt: '2027-02-01T06:00:00.000Z',
    reopenReasonCode: 'CUSTOMER_RETURNED',
  };
  const response = await post(`/api/renewals/${s.renewalId}/reopen`, reopen);
  expect(response.status, await response.clone().text()).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'SALES_CYCLE_REOPEN_REQUIRED' } });
  const command = {
    ...reopen,
    salesCycle: {
      caseId: s.caseId,
      expectedCaseVersion: cycle.caseVersion,
      resultRevisionId: cycle.resultRevisionId,
      successorCaseId: cycle.followup!.caseId,
    },
  };
  const reopenUrl = `/api/renewals/${s.renewalId}/reopen`;
  const key = crypto.randomUUID(),
    before = await counts();
  await f.db
    .prepare(
      "CREATE TRIGGER recall_fail BEFORE INSERT ON audit_events WHEN NEW.action='renewal.reopened' BEGIN SELECT RAISE(ABORT,'TEST_RECALL_ROLLBACK'); END",
    )
    .run();
  try {
    expect((await post(reopenUrl, command, key)).status).toBe(500);
  } finally {
    await f.db.prepare('DROP TRIGGER recall_fail').run();
  }
  expect(await counts()).toEqual(before);
  expect(
    await f.db
      .prepare('SELECT result FROM sales_cases WHERE id=?')
      .bind(cycle.followup!.caseId)
      .first(),
  ).toEqual({ result: 'OPEN' });
  const result = await data<{ primaryTaskId: string }>(await post(reopenUrl, command, key));
  expect(await data(await post(reopenUrl, command, key))).toEqual(result);
  expect(await data(await post(url(s), body(s), lostKey))).toEqual(lost);
  expect(
    await f.db
      .prepare('SELECT result,active_task_id FROM sales_cases WHERE id=?')
      .bind(cycle.followup!.caseId)
      .first(),
  ).toEqual({ result: 'VOIDED', active_task_id: null });
  expect(
    await f.db
      .prepare('SELECT status,version FROM tasks WHERE id=?')
      .bind(cycle.followup!.taskId)
      .first(),
  ).toEqual({ status: 'COMPLETED', version: 2 });
  const again = body(s);
  again.expectedPrimaryTaskId = result.primaryTaskId;
  again.expectedRenewalVersion = 3;
  again.salesCycle.expectedCaseVersion = 3;
  const newLoss = await data<RenewalLostResult>(await post(url(s), again));
  expect(newLoss.salesCycle!.followup!.caseId).not.toBe(cycle.followup!.caseId);
  expect(await data(await post(reopenUrl, command, key))).toEqual(result);
  const old = await create(),
    { salesCycle: unused, ...legacy } = body(old);
  void unused;
  await data(await post(url(old), legacy));
  expect((await post(`/api/renewals/${old.renewalId}/reopen`, reopen)).status).toBe(200);
});

it('keeps a successor intact if it belongs to another worker or its followup has advanced', async () => {
  const source = await create(),
    lost = await data<RenewalLostResult>(await post(url(source), body(source))),
    cycle = lost.salesCycle!;
  const command = {
    expectedRenewalVersion: 2,
    expectedTaskVersion: 2,
    replacementDueAt: '2027-02-01T06:00:00.000Z',
    reopenReasonCode: 'CUSTOMER_RETURNED',
    salesCycle: {
      caseId: source.caseId,
      expectedCaseVersion: cycle.caseVersion,
      resultRevisionId: cycle.resultRevisionId,
      successorCaseId: cycle.followup!.caseId,
    },
  };
  const path = `/api/renewals/${source.renewalId}/reopen`;
  const other = await post(path, command, crypto.randomUUID(), 'cycle-other');
  expect(other.status).toBe(409);
  expect(await other.json()).toMatchObject({
    error: { code: 'SALES_CYCLE_SUCCESSOR_UNAVAILABLE' },
  });
  await data(
    await post(`/api/sales-cases/${cycle.followup!.caseId}/followup`, {
      expectedCaseVersion: 1,
      expectedTaskId: cycle.followup!.taskId,
      expectedTaskVersion: 1,
      dueAt: '2028-01-31T06:00:00.000Z',
      reasonCode: 'CALL_AGAIN',
      notes: null,
    }),
  );
  const before = await counts();
  const advanced = await post(path, command);
  expect(advanced.status).toBe(409);
  expect(await advanced.json()).toMatchObject({
    error: { code: 'SALES_CYCLE_SUCCESSOR_UNAVAILABLE' },
  });
  expect(await counts()).toEqual(before);
});
it('reopens an explicit no-followup loss without creating or recalling a successor', async () => {
  const source = await create();
  const close = body(source);
  const lost = await data<RenewalLostResult>(
    await post(url(source), {
      ...close,
      salesCycle: {
        ...close.salesCycle,
        notes: 'Müşteri tekrar iletişim istemedi.',
        nextCycle: { mode: 'NO_FOLLOW_UP', exceptionCode: 'NO_FURTHER_CONTACT' },
      },
    }),
  );
  const cycle = lost.salesCycle!;
  const command = {
    expectedRenewalVersion: lost.renewalVersion,
    expectedTaskVersion: lost.taskVersion,
    replacementDueAt: '2027-02-01T06:00:00.000Z',
    reopenReasonCode: 'CUSTOMER_RETURNED',
    salesCycle: {
      caseId: source.caseId,
      expectedCaseVersion: cycle.caseVersion,
      resultRevisionId: cycle.resultRevisionId,
      successorCaseId: null,
    },
  };
  const before = await counts();
  const path = `/api/renewals/${source.renewalId}/reopen`;
  const key = crypto.randomUUID();
  const saved = await data(await post(path, command, key));
  expect(saved).toMatchObject({ salesCycle: { successorCaseId: null, successorTaskId: null } });
  expect(await data(await post(path, command, key))).toEqual(saved);
  expect(await counts()).toEqual({
    ...before,
    tasks: Number(before?.tasks) + 1,
    receipts: Number(before?.receipts) + 1,
  });
});

it('uses the replacement primary Task without rewriting the historical adoption link', async () => {
  const s = await create();
  const replacement = await data<{ replacementTaskId: string; renewalVersion: number }>(
    await post(`/api/renewals/${s.renewalId}/tasks/${s.taskId}/complete`, {
      expectedRenewalVersion: 1,
      expectedTaskVersion: 1,
      replacementDueAt: '2027-01-15T06:00:00.000Z',
      followupReason: 'CALL_AGAIN',
    }),
  );
  const b = body(s);
  b.expectedPrimaryTaskId = replacement.replacementTaskId;
  b.expectedRenewalVersion = replacement.renewalVersion;
  const r = await data<RenewalLostResult>(await post(url(s), b));
  expect(r.primaryTaskId).toBe(replacement.replacementTaskId);
  expect(
    await f.db
      .prepare('SELECT task_id FROM sales_case_tasks WHERE case_id=?')
      .bind(s.caseId)
      .first(),
  ).toEqual({ task_id: s.taskId });
});
it('proves actual renewal/receipt/history lineage and rejects missing results and successors during recovery', async () => {
  const query = async (sql: string) => (await f.db.prepare(sql).all()).results;
  const restored = new DatabaseSync(':memory:');
  try {
    const schema = await f.db
      .prepare(
        "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY type,name",
      )
      .all<{ name: string; type: string; sql: string }>();
    const tables = schema.results.filter((object) => object.type === 'table');
    for (const table of tables) restored.exec(table.sql);
    for (const index of schema.results.filter((object) => object.type === 'index'))
      restored.exec(index.sql);
    restored.exec('BEGIN; PRAGMA defer_foreign_keys=ON');
    const quoteIdentifier = (id: string) => '"' + id.replaceAll('"', '""') + '"';
    for (const table of tables) {
      const name = quoteIdentifier(table.name);
      const rows = (
        await f.db.prepare('SELECT * FROM ' + name).all<Record<string, string | number | null>>()
      ).results;
      if (!rows.length) continue;
      const columns = Object.keys(rows[0]!);
      const insert = restored.prepare(
        `INSERT INTO ${name} (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
      );
      for (const row of rows) insert.run(...columns.map((column) => row[column]!));
    }
    restored.exec('COMMIT');
    for (const object of schema.results.filter((object) =>
      ['trigger', 'view'].includes(object.type),
    ))
      restored.exec(object.sql);
    expect(restored.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const restoredQuery = (sql: string) => restored.prepare(sql).all();
    await verifySalesRecovery(restoredQuery);
    await verifySalesLossRecovery(restoredQuery);
  } finally {
    restored.close();
  }
  for (const table of ['sales_case_result_revisions', 'sales_case_history', 'sales_cases'])
    await expect(
      verifySalesLossRecovery(async (sql) => (sql === `SELECT * FROM ${table}` ? [] : query(sql))),
    ).rejects.toThrow('OPERATIONAL_RECOVERY_INVALID');
});
it.each(['permission', 'session'] as const)(
  'rejects a final %s revocation without leaving a successor or partial renewal result',
  async (kind) => {
    const s = await create(),
      before = await counts(),
      original = f.env.DB,
      csrf = await f.csrf(cookies['cycle-owner']!);
    let prepared = false,
      revoked = false;
    f.env.DB = {
      prepare(sql: string) {
        if (/INSERT INTO sales_case_result_revisions/.test(sql)) prepared = true;
        return original.prepare(sql);
      },
      batch: async (statements: D1PreparedStatement[]) => {
        if (prepared && !revoked) {
          revoked = true;
          if (kind === 'permission')
            await original
              .prepare(
                "UPDATE agency_memberships SET permission_version=permission_version+1,version=version+1 WHERE id='membership-cycle-owner'",
              )
              .run();
          else
            await original
              .prepare(
                "UPDATE local_sessions SET revoked_at=? WHERE user_id='cycle-owner' AND revoked_at IS NULL",
              )
              .bind(Date.now())
              .run();
        }
        return original.batch(statements);
      },
    } as D1Database;
    try {
      const r = await f.request(url(s), 'POST', cookies['cycle-owner'], body(s), csrf, {
        'idempotency-key': crypto.randomUUID(),
      });
      expect(revoked).toBe(true);
      expect(r.status, await r.clone().text()).toBe(403);
    } finally {
      f.env.DB = original;
      cookies['cycle-owner'] = (await f.session('cycle-owner')).cookie;
    }
    expect(await counts()).toEqual(before);
  },
);

it('merges equal dates across sources with a single cursor and includes day 15, overdue and future searches', async () => {
  const openA = await create(),
    openB = await create(),
    lost = await firstLoss('cycle-owner');
  const day = vi.spyOn(profile, 'istanbulToday');
  const read = async (query = '', who = 'cycle-owner') =>
    data<{ items: { id: string }[]; tracking: { id: string }[]; nextCursor: string | null }>(
      await f.request('/api/renewals?inbox=1' + query, 'GET', cookies[who]),
    );
  try {
    day.mockReturnValue('2027-01-04');
    expect((await read()).items.map((r) => r.id)).not.toContain(openA.renewalId);
    expect((await read('&q=' + openA.policyId)).items).toMatchObject([{ id: openA.renewalId }]);
    expect((await read('&q=' + lost.policyId)).tracking).toMatchObject([{ id: lost.next.caseId }]);
    day.mockReturnValue('2027-01-05');
    const inside = await read('&limit=50', 'cycle-staff');
    expect(inside.items.map((r) => r.id)).toEqual(
      expect.arrayContaining([openA.renewalId, openB.renewalId]),
    );
    expect(JSON.stringify(inside)).not.toMatch(/followupDueAt|taskId|assignee|notes|phone/);
    for (const id of [openA.policyId, openB.policyId, lost.policyId]) {
      await f.db
        .prepare(
          "UPDATE policies SET end_date='2028-02-29',policy_number=?,normalized_policy_number=? WHERE id=?",
        )
        .bind('INBOX' + id, 'INBOX' + id.replaceAll('-', '').toUpperCase(), id)
        .run();
    }
    day.mockReturnValue('2028-03-04');
    let cursor: string | null = null;
    const ids: string[] = [];
    do {
      const page = await read(
        '&limit=1&q=INBOX' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      );
      ids.push(...[...page.items, ...page.tracking].map((x) => x.id));
      cursor = page.nextCursor;
    } while (cursor && ids.length < 6);
    expect(ids).toEqual([
      ...[openA, openB].sort((a, b) => (a.policyId < b.policyId ? -1 : 1)).map((s) => s.renewalId),
      lost.next.caseId,
    ]);
    expect(cursor).toBeNull();
  } finally {
    day.mockRestore();
  }
});

it('previews ungenerated policies from day 15 without creating work or duplicating a generated renewal', async () => {
  const id = crypto.randomUUID();
  await f.db
    .prepare(
      "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'agency-auth-test','cycle-c','cycle-i','cycle-p','cycle-b','cycle-pay','membership-cycle-owner',?,?,'2031-01-20','2032-01-20',12345,'TRY')",
    )
    .bind(id, id, id.replaceAll('-', '').toUpperCase())
    .run();
  const window = async (days: number) =>
    f.db
      .prepare(
        "INSERT INTO agency_settings(id,agency_id,default_insurer_id,renewal_window_days) VALUES('cycle-settings','agency-auth-test','cycle-i',?) ON CONFLICT(agency_id) DO UPDATE SET renewal_window_days=excluded.renewal_window_days",
      )
      .bind(days)
      .run();
  const read = async (query = '') =>
    data<{
      previews: { policy: { id: string }; renewalAvailableOn: string }[];
      items: { id: string }[];
    }>(
      await f.request('/api/renewals?inbox=today&limit=50' + query, 'GET', cookies['cycle-owner']),
    );
  const day = vi.spyOn(profile, 'istanbulToday');
  try {
    await window(1);
    day.mockReturnValue('2032-01-04');
    expect((await read()).previews.map((x) => x.policy.id)).not.toContain(id);
    expect((await read('&q=' + id)).previews).toMatchObject([
      { policy: { id }, renewalAvailableOn: '2032-01-19' },
    ]);
    day.mockReturnValue('2032-01-05');
    expect((await read()).previews.map((x) => x.policy.id)).toContain(id);
    day.mockReturnValue('2032-01-21');
    expect(
      (
        await data<{ previews: { policy: { id: string } }[] }>(
          await f.request('/api/renewals?inbox=1&q=' + id, 'GET', cookies['cycle-owner']),
        )
      ).previews,
    ).toMatchObject([{ policy: { id } }]);
    await f.db
      .prepare(
        "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES(?,'agency-auth-test',?,'membership-cycle-owner')",
      )
      .bind(id, id)
      .run();
    day.mockReturnValue('2032-01-19');
    expect(await read('&q=' + id)).toMatchObject({ items: [{ id }], previews: [] });
  } finally {
    day.mockRestore();
    await window(30);
  }
});

it('a sale retires only the exact loss chain, including stale links, without removing history', async () => {
  const s = await firstLoss('cycle-owner'),
    other = await firstLoss('cycle-owner');
  const cookie = cookies['cycle-owner'];
  const inbox = async (id: string) =>
    data<{ tracking: { id: string }[] }>(
      await f.request('/api/renewals?inbox=1&q=' + id, 'GET', cookie),
    );
  expect((await inbox(s.policyId)).tracking).toMatchObject([{ id: s.next.caseId }]);
  const path = '/api/policies/' + s.policyId;
  const c = await data<{ policyVersion: number; targetSetFingerprint: string }>(
    await f.request(path + '/cancellation-context', 'GET', cookie),
  );
  await data(
    await post(path + '/cancel', {
      expectedPolicyVersion: c.policyVersion,
      targetSetFingerprint: c.targetSetFingerprint,
      reasonCode: 'VEHICLE_SOLD',
      reasonNotes: null,
      cancellationDate: '2026-12-12',
    }),
  );
  expect((await inbox(s.policyId)).tracking).toEqual([]);
  expect((await portfolio('&q=' + s.policyId)).items).toEqual([]);
  expect((await listNext('&q=' + s.policyId, 'cycle-owner')).items).toEqual([]);
  expect((await inbox(other.policyId)).tracking).toMatchObject([{ id: other.next.caseId }]);
  const stale = await post('/api/sales-cases/' + s.next.caseId + '/followup', {
    expectedCaseVersion: 1,
    sharedDate: '2030-02-28',
    dateBasis: 'KNOWN_END_DATE',
  });
  expect([404, 409]).toContain(stale.status);
  expect(
    await f.db.prepare('SELECT version FROM sales_cases WHERE id=?').bind(s.next.caseId).first(),
  ).toMatchObject({ version: 1 });
});

it('lets the owner enter a new date after non-sale cancellation without reviving a cancelled policy', async () => {
  const s = await create('cycle-owner', true);
  await f.db
    .prepare(
      "INSERT INTO loss_reasons(id,agency_id,code,name) VALUES('cycle-other-loss','agency-auth-test','OTHER','Diğer')",
    )
    .run();
  const path = '/api/policies/' + s.policyId;
  const c = await data<{
    policyVersion: number;
    targetSetFingerprint: string;
    expectedRenewal: unknown;
  }>(await f.request(path + '/cancellation-context', 'GET', cookies['cycle-owner']));
  await data(
    await post(path + '/cancel', {
      expectedPolicyVersion: c.policyVersion,
      targetSetFingerprint: c.targetSetFingerprint,
      expectedRenewal: c.expectedRenewal,
      lossReasonId: 'cycle-other-loss',
      reasonCode: 'OTHER',
      reasonNotes: 'İptal edildi',
      cancellationDate: '2026-12-12',
    }),
  );
  const read = async () =>
    data<{ tracking: { id: string; cycleDate: string | null }[] }>(
      await f.request('/api/renewals?inbox=1&q=' + s.policyId, 'GET', cookies['cycle-owner']),
    );
  expect((await read()).tracking).toMatchObject([
    { id: s.renewalId, cycleDate: null, origin: 'LEGACY' },
  ]);
  const command = {
    context: 'NEW_BUSINESS',
    branchId: 'cycle-b',
    cycleDate: '2028-01-25',
    dateBasis: 'KNOWN_END_DATE',
    tracking: { renewalId: s.renewalId },
    followup: { dueAt: '2028-01-12T06:00:00.000Z' },
  };
  const created = await data<{ caseId: string }>(
    await post('/api/customers/cycle-c/sales-cases', command),
    201,
  );
  expect((await read()).tracking).toMatchObject([
    { id: created.caseId, cycleDate: command.cycleDate },
  ]);
  expect((await post('/api/customers/cycle-c/sales-cases', command)).status).toBe(409);
  expect(
    await f.db.prepare('SELECT status FROM policies WHERE id=?').bind(s.policyId).first(),
  ).toEqual({ status: 'CANCELLED' });
});
