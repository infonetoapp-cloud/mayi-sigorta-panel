// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { customerHistoryPage } from '../src/shared/customer-history';
import { customerCoverageFixture } from './support/customer-coverage-fixture';

let f: Awaited<ReturnType<typeof customerCoverageFixture>>;
const customer = 'history-customer';
const path = `/api/customers/${customer}/history`;

beforeAll(async () => {
  f = await customerCoverageFixture();
  await f.customer(customer);
  await f.customer('history-other');
  await f.seed('history-foreign', 'OWNER', false, 'history-foreign-agency');
  await f.seed('history-notes-only');
  await f.db
    .prepare(
      "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES('history-note-grant','membership-history-notes-only','customer.read','AGENCY')",
    )
    .run();
}, 120000);
afterAll(async () => f?.mf.dispose());

async function read(url = path, cookie = f.owner) {
  const response = await f.request(url, 'GET', cookie);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  return customerHistoryPage.parse(((await response.json()) as { data: unknown }).data);
}
async function post(url: string, body: unknown, key = crypto.randomUUID(), cookie = f.owner) {
  return f.request(url, 'POST', cookie, body, await f.csrf(cookie), {
    'idempotency-key': key,
  });
}
it('merges stored premiums, amendments, notes and all price revisions in one authorized timeline', async () => {
  await f.policy('history-policy', customer);
  await f.policy('history-health', customer, 'health');
  // The timeline orders by time, then kind, then id. Rows written back to back can share a
  // millisecond, so give the policy and its amendment distinct past times.
  await f.db.batch([
    f.db.prepare(
      "UPDATE policies SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 minutes') WHERE id IN ('history-policy','history-health')",
    ),
    f.db.prepare(
      `INSERT INTO policy_amendments
    (id,agency_id,policy_id,external_reference,effective_date,description,premium_difference_minor,currency,created_at)
    VALUES('history-amendment','agency-auth-test','history-policy','ZEYIL-H','2026-10-17','Araç bilgisi güncellendi.',-1250,'TRY',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute'))`,
    ),
  ]);
  const note = await post(`/api/customers/${customer}/notes`, {
    content: 'Saat 16.00 sonrası aranabilir.',
  });
  expect(note.status).toBe(201);
  const sale = await post(`/api/customers/${customer}/sales-cases`, {
    context: 'NEW_BUSINESS',
    branchId: 'coverage-kasko',
    cycleDate: null,
    dateBasis: 'MANUAL',
    followup: { dueAt: new Date(Date.now() + 86400000).toISOString() },
    confirmSimilar: true,
  });
  expect(sale.status, await sale.clone().text()).toBe(201);
  const { data: record } = (await sale.json()) as { data: { caseId: string; caseVersion: number } };
  const prices = `/api/sales-cases/${record.caseId}/prices`;
  const price = await post(prices, {
    expectedCaseVersion: record.caseVersion,
    insurerId: 'coverage-i',
    amountMinor: 520050,
    currency: 'TRY',
    termsNote: null,
    offeredPeriod: null,
  });
  expect(price.status, await price.clone().text()).toBe(201);
  const { data: revision } = (await price.json()) as {
    data: { caseVersion: number; priceId: string; priceVersion: number };
  };
  const revised = await post(prices + '/' + revision.priceId + '/revisions', {
    expectedCaseVersion: revision.caseVersion,
    expectedPriceVersion: revision.priceVersion,
    amountMinor: 540075,
    currency: 'TRY',
    termsNote: null,
    offeredPeriod: null,
  });
  expect(revised.ok, await revised.clone().text()).toBe(true);
  for (const cookie of [f.owner, f.member]) {
    const { items } = await read(path, cookie);
    expect(items.map((item) => item.kind)).toEqual([
      'PRICE',
      'PRICE',
      'NOTE',
      'AMENDMENT',
      'POLICY',
    ]);
    expect(items[0]).toMatchObject({ amountMinor: 540075, label: 'Sentetik Sigorta' });
    expect(items[1]).toMatchObject({ amountMinor: 520050 });
    expect(items[3]).toMatchObject({ amountMinor: -1250, policyId: 'history-policy' });
    expect(items[4]).toMatchObject({ amountMinor: 10000 });
    expect(JSON.stringify(items)).not.toMatch(/taskId|health|assigneeMembershipId/);
  }
  const onlyNotes = (await f.session('history-notes-only')).cookie;
  expect((await read(path, onlyNotes)).items.map((item) => item.kind)).toEqual(['NOTE']);
  const foreign = (await f.session('history-foreign')).cookie;
  expect((await f.request(path, 'GET', foreign)).status).toBe(404);
});
it('merges a conversation note before pagination and enforces interaction and health read scope', async () => {
  const company = 'history-company';
  const url = `/api/customers/${company}/history`;
  await f.customer(company);
  await f.db
    .prepare(
      "UPDATE customers SET type='COMPANY',first_name=NULL,last_name=NULL,company_title=display_name WHERE id=?",
    )
    .bind(company)
    .run();
  await f.policy('history-conversation-policy', company);
  await f.policy('history-conversation-health', company, 'health');
  await f.db.batch([
    f.db.prepare(
      "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES('history-renewal','agency-auth-test','history-conversation-policy','membership-coverage-owner'),('history-renewal-health','agency-auth-test','history-conversation-health','membership-coverage-owner')",
    ),
    f.db
      .prepare(
        "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind) VALUES('history-original-task','agency-auth-test',?,'history-renewal','RENEWAL_FOLLOWUP','Yenileme takibi','2026-11-26T00:00:00.000Z','membership-coverage-owner','SYSTEM')",
      )
      .bind(company),
    f.db
      .prepare(
        "INSERT INTO company_contacts(id,agency_id,customer_id,first_name,last_name) VALUES('history-contact','agency-auth-test',?,'Örnek','Temsilci')",
      )
      .bind(company),
  ]);
  const dueAt = new Date(Date.now() + 86400000).toISOString();
  const conversationKey = crypto.randomUUID();
  const conversation = await post(
    '/api/renewals/history-renewal/interactions',
    {
      outcome: 'CONTACT_CONFIRMED',
      channel: 'PHONE',
      occurredAt: new Date(Date.now() - 60000).toISOString(),
      companyContactId: 'history-contact',
      note: 'Tek satırdaki görüşme notu.',
      followup: {
        taskId: 'history-original-task',
        expectedTaskVersion: 1,
        expectedRenewalVersion: 1,
        replacementDueAt: dueAt,
      },
    },
    conversationKey,
  );
  expect(conversation.status, await conversation.clone().text()).toBe(201);
  // A second tab still showing the old follow-up learns that it was closed, by whom and when.
  const staleTab = await post(
    '/api/renewals/history-renewal/interactions',
    {
      outcome: 'ATTEMPT_NO_RESPONSE',
      channel: 'PHONE',
      occurredAt: new Date(Date.now() - 30000).toISOString(),
      companyContactId: null,
      note: null,
      followup: {
        taskId: 'history-original-task',
        expectedTaskVersion: 1,
        expectedRenewalVersion: 1,
        replacementDueAt: dueAt,
      },
    },
    crypto.randomUUID(),
  );
  const staleBody = (await staleTab.json()) as {
    error: { closedTask?: { closedAt: string; self: boolean } };
  };
  expect(staleTab.status, JSON.stringify(staleBody)).toBe(409);
  expect(staleBody.error.closedTask).toMatchObject({ self: true });
  expect(Date.parse(staleBody.error.closedTask!.closedAt)).not.toBeNaN();
  const {
    data: { interactionId, followup },
  } = (await conversation.json()) as {
    data: { interactionId: string; followup: { replacementTaskId: string } };
  };
  const followupLink = () =>
    f.db
      .prepare('SELECT task_id FROM renewal_interaction_followups WHERE interaction_id=?')
      .bind(interactionId)
      .first();
  expect(await followupLink()).toEqual({ task_id: followup.replacementTaskId });
  // Recreate the migration against a conversation produced without the new link table.
  await f.db.prepare('DROP TABLE renewal_interaction_followups').run();
  for (const statement of readFileSync(
    'db/migrations/0041_renewal_interaction_followups.sql',
    'utf8',
  )
    .split('--> statement-breakpoint')
    .map((part) => part.trim())
    .filter(Boolean)) {
    await f.db.prepare(statement).run();
  }
  expect(await followupLink()).toEqual({ task_id: followup.replacementTaskId });
  await f.db
    .prepare('DELETE FROM operation_receipts WHERE idempotency_key=?')
    .bind(conversationKey)
    .run();
  const standalone = await post('/api/renewals/history-renewal/interactions', {
    outcome: 'NOTE',
    channel: 'OTHER',
    occurredAt: new Date(Date.now() - 30000).toISOString(),
    companyContactId: 'history-contact',
    note: 'Bağımsız görüşme notu.',
  });
  expect(standalone.status, await standalone.clone().text()).toBe(201);
  await f.db.batch([
    f.db
      .prepare(
        "INSERT INTO renewal_interactions(id,agency_id,renewal_id,customer_id,company_contact_id,outcome,channel,note,occurred_at,actor_user_id,actor_membership_id) VALUES('history-hidden-contact','agency-auth-test','history-renewal-health',?,'history-contact','NOTE','OTHER','Yetkisiz sağlık notu','2026-10-16T07:00:00.000Z','coverage-owner','membership-coverage-owner')",
      )
      .bind(company),
    f.db.prepare(
      "UPDATE company_contacts SET status='INACTIVE', version=version+1 WHERE id='history-contact'",
    ),
  ]);

  for (const cookie of [f.owner, f.member]) {
    const items = (await read(url, cookie)).items.filter((entry) => entry.kind === 'INTERACTION');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      outcome: 'NOTE',
      contactName: 'Örnek Temsilci',
      content: 'Bağımsız görüşme notu.',
      followup: null,
    });
    expect(items[1]).toMatchObject({
      id: interactionId,
      outcome: 'CONTACT_CONFIRMED',
      contactName: 'Örnek Temsilci',
      content: 'Tek satırdaki görüşme notu.',
      followup: { dueAt, taskId: followup.replacementTaskId, status: 'OPEN' },
    });
    const latest = await read(url + '?kind=INTERACTION', cookie);
    expect(latest.items).toEqual([items[0]]);
    expect(latest.nextCursor).toBeTruthy();
    expect(
      (
        await read(
          url + '?kind=INTERACTION&cursor=' + encodeURIComponent(latest.nextCursor!),
          cookie,
        )
      ).items,
    ).toEqual([items[1]]);
    expect(
      (await f.request(url + '?cursor=' + encodeURIComponent(latest.nextCursor!), 'GET', cookie))
        .status,
    ).toBe(400);
  }
  expect(
    (
      await f.request(
        `/api/tasks/${followup.replacementTaskId}/context?queue=WORK&unified=true`,
        'GET',
        f.owner,
      )
    ).status,
  ).toBe(200);
  const operationUrl = '/api/renewals/history-renewal/operation-context';
  const completeUrl =
    '/api/renewals/history-renewal/tasks/' + followup.replacementTaskId + '/complete';
  const noPlan = { expectedRenewalVersion: 1, expectedTaskVersion: 1 };
  const rootDue = new Date(Date.parse(dueAt) + 3600000).toISOString();
  const rootRescheduleUrl = completeUrl.replace(/complete$/, 'reschedule');
  const reschedule = { ...noPlan, dueAt: rootDue };
  const notesOnly = (await f.session('history-notes-only')).cookie;
  expect((await read(url + '?kind=INTERACTION', notesOnly)).items).toEqual([]);
  expect(
    (await post(rootRescheduleUrl, { ...reschedule, dueAt: '2020-01-01T10:00:00.000Z' })).status,
  ).toBe(400);
  const denied = await f.request(
    rootRescheduleUrl,
    'POST',
    notesOnly,
    reschedule,
    await f.csrf(notesOnly),
    {
      'idempotency-key': crypto.randomUUID(),
    },
  );
  expect([403, 404]).toContain(denied.status);
  const rescheduleKey = crypto.randomUUID();
  const moved = await post(rootRescheduleUrl, reschedule, rescheduleKey, f.member);
  expect(moved.status, await moved.clone().text()).toBe(200);
  const movedData = (await moved.json()) as { data: unknown };
  expect(movedData.data).toMatchObject({
    dueAt: rootDue,
    taskId: followup.replacementTaskId,
    taskVersion: 2,
    renewalVersion: 1,
  });
  expect(
    await (await post(rootRescheduleUrl, reschedule, rescheduleKey, f.member)).json(),
  ).toMatchObject({
    replayed: true,
    data: movedData.data,
  });
  expect((await post(rootRescheduleUrl, reschedule)).status).toBe(409);
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      taskId: followup.replacementTaskId,
      status: 'OPEN',
      edit: { taskId: followup.replacementTaskId, taskVersion: 2, dueAt: rootDue },
    },
  });
  const afterReschedule = { ...noPlan, expectedTaskVersion: 2 };
  const completionKey = crypto.randomUUID();
  const completed = await post(completeUrl, afterReschedule, completionKey);
  expect(completed.status, await completed.clone().text()).toBe(200);
  const completedResponse = (await completed.json()) as { data: Record<string, unknown> };
  expect(completedResponse.data).toMatchObject({
    renewalId: 'history-renewal',
    completedTaskId: followup.replacementTaskId,
    completedTaskVersion: 3,
  });
  expect(completedResponse.data).not.toHaveProperty('replacementTaskId');
  const replay = await post(completeUrl, afterReschedule, completionKey);
  expect(replay.status, await replay.clone().text()).toBe(200);
  expect(await replay.json()).toMatchObject({ replayed: true, data: completedResponse.data });
  const current = await f.request(operationUrl, 'GET', f.owner);
  expect(await current.json()).toMatchObject({ success: true, data: null });
  const deferred = await f.request(operationUrl + '?plan=true', 'GET', f.owner);
  expect(deferred.status, await deferred.clone().text()).toBe(200);
  expect(await deferred.json()).toMatchObject({
    data: { taskId: followup.replacementTaskId, taskVersion: 3, renewalVersion: 1 },
  });
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      taskId: null,
      status: 'COMPLETED',
      edit: null,
      planned: null,
      planFrom: {
        renewalId: 'history-renewal',
        renewalVersion: 1,
        taskId: followup.replacementTaskId,
        taskVersion: 3,
        dueAt: rootDue,
      },
    },
  });
  expect((await post(rootRescheduleUrl, { ...noPlan, dueAt, expectedTaskVersion: 3 })).status).toBe(
    409,
  );
  const newPlan = { ...noPlan, expectedTaskVersion: 3, planOnly: true, replacementDueAt: dueAt };
  expect((await post(completeUrl, newPlan, completionKey)).status).toBe(409);
  const planningKey = crypto.randomUUID();
  const planned = await post(completeUrl, newPlan, planningKey);
  expect(planned.status, await planned.clone().text()).toBe(200);
  const plan = (await planned.json()) as { data: { taskId: string } };
  expect(plan.data.taskId).not.toBe(followup.replacementTaskId);
  expect(await (await post(completeUrl, newPlan, planningKey)).json()).toMatchObject({
    data: plan.data,
    replayed: true,
  });
  expect((await post(completeUrl, newPlan)).status).toBe(409);
  expect(await (await f.request(operationUrl, 'GET', f.owner)).json()).toMatchObject({
    data: { taskId: plan.data.taskId },
  });
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      taskId: null,
      status: 'COMPLETED',
      planFrom: null,
      planned: { dueAt, taskId: plan.data.taskId, status: 'OPEN' },
    },
  });
  const laterUrl = '/api/renewals/history-renewal/tasks/' + plan.data.taskId + '/complete';
  expect((await post(laterUrl, noPlan)).status).toBe(200);
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      planFrom: { taskId: plan.data.taskId, taskVersion: 2 },
      planned: { dueAt, taskId: null, status: 'COMPLETED' },
    },
  });
  const laterDue = new Date(Date.parse(dueAt) + 86400000).toISOString();
  const laterRequest = {
    ...newPlan,
    expectedTaskVersion: 2,
    replacementDueAt: laterDue,
  };
  const laterKey = crypto.randomUUID();
  const later = await post(laterUrl, laterRequest, laterKey);
  expect(later.status, await later.clone().text()).toBe(200);
  const laterPlan = (await later.json()) as { data: { taskId: string } };
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      status: 'COMPLETED',
      planFrom: null,
      planned: { dueAt: laterDue, taskId: laterPlan.data.taskId, status: 'OPEN' },
    },
  });
  const latestDue = new Date(Date.parse(laterDue) + 3600000).toISOString();
  const latestReschedule = await post(
    '/api/renewals/history-renewal/tasks/' + laterPlan.data.taskId + '/reschedule',
    { ...noPlan, dueAt: latestDue },
  );
  expect(latestReschedule.status, await latestReschedule.clone().text()).toBe(200);
  const planReplay = await post(laterUrl, laterRequest, laterKey);
  expect(planReplay.status, await planReplay.clone().text()).toBe(200);
  expect(await planReplay.json()).toMatchObject({ replayed: true, data: laterPlan.data });
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      status: 'COMPLETED',
      planned: {
        dueAt: latestDue,
        taskId: laterPlan.data.taskId,
        status: 'OPEN',
        edit: { taskId: laterPlan.data.taskId, taskVersion: 2 },
      },
    },
  });
  expect(
    (await read(url, f.member)).items.find((entry) => entry.id === interactionId),
  ).toMatchObject({
    followup: { planned: { taskId: laterPlan.data.taskId, dueAt: latestDue } },
  });

  // Seed a date that has already elapsed by the time the user cancels the open task.
  const cancelledDue = new Date(Date.now() - 2 * 86400000).toISOString();
  await f.db
    .prepare('UPDATE tasks SET due_at=? WHERE agency_id=? AND id=?')
    .bind(cancelledDue, 'agency-auth-test', laterPlan.data.taskId)
    .run();
  const statisticsUrl = '/api/tasks/statistics';
  const statsBefore = await f.request(statisticsUrl, 'GET', f.owner);
  expect(statsBefore.status).toBe(200);
  const { data: stats } = (await statsBefore.json()) as {
    data: { summary: { completedLast30Days: number; overdue: number } };
  };
  const cancelUrl = '/api/renewals/history-renewal/tasks/' + laterPlan.data.taskId + '/cancel';
  const cancelInput = { ...noPlan, expectedTaskVersion: 2 };
  expect((await post(cancelUrl, noPlan)).status).toBe(409);
  const deniedCancel = await f.request(
    cancelUrl,
    'POST',
    notesOnly,
    cancelInput,
    await f.csrf(notesOnly),
    {
      'idempotency-key': crypto.randomUUID(),
    },
  );
  expect([403, 404]).toContain(deniedCancel.status);
  const cancelKey = crypto.randomUUID();
  const cancelled = await post(cancelUrl, cancelInput, cancelKey, f.member);
  expect(cancelled.status, await cancelled.clone().text()).toBe(200);
  const cancelledResult = (await cancelled.json()) as { data: unknown };
  expect(cancelledResult.data).toMatchObject({
    renewalId: 'history-renewal',
    taskId: laterPlan.data.taskId,
    taskVersion: 3,
    renewalVersion: 1,
  });
  expect(await (await post(cancelUrl, cancelInput, cancelKey, f.member)).json()).toMatchObject({
    data: cancelledResult.data,
    replayed: true,
  });
  expect((await post(cancelUrl, { ...cancelInput, expectedTaskVersion: 3 })).status).toBe(409);
  expect(await (await f.request(operationUrl, 'GET', f.owner)).json()).toMatchObject({
    success: true,
    data: null,
  });
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      status: 'COMPLETED',
      planned: {
        dueAt: cancelledDue,
        status: 'CANCELLED',
        taskId: null,
        edit: null,
        cancelledTaskId: laterPlan.data.taskId,
        restore: { taskId: laterPlan.data.taskId, taskVersion: 3, dueAt: cancelledDue },
      },
      planFrom: { taskId: laterPlan.data.taskId, taskVersion: 3 },
    },
  });
  expect(await (await f.request(statisticsUrl, 'GET', f.owner)).json()).toMatchObject({
    data: {
      summary: {
        completedLast30Days: stats.summary.completedLast30Days,
        overdue: stats.summary.overdue - 1,
      },
    },
  });

  const restoreUrl = cancelUrl.replace(/cancel$/, 'restore');
  const restoreInput = { ...noPlan, expectedTaskVersion: 3 };
  const deniedRestore = await f.request(
    restoreUrl,
    'POST',
    notesOnly,
    restoreInput,
    await f.csrf(notesOnly),
    { 'idempotency-key': crypto.randomUUID() },
  );
  expect([403, 404]).toContain(deniedRestore.status);
  expect((await post(restoreUrl, cancelInput)).status).toBe(409);
  const restoreKey = crypto.randomUUID();
  const restored = await post(restoreUrl, restoreInput, restoreKey, f.member);
  expect(restored.status, await restored.clone().text()).toBe(200);
  const { data: restoredData } = (await restored.json()) as { data: unknown };
  expect(restoredData).toMatchObject({
    taskId: laterPlan.data.taskId,
    dueAt: cancelledDue,
    taskVersion: 4,
    renewalVersion: 1,
  });
  expect(await (await post(restoreUrl, restoreInput, restoreKey, f.member)).json()).toMatchObject({
    data: restoredData,
    replayed: true,
  });
  expect(await (await post(cancelUrl, cancelInput, cancelKey, f.member)).json()).toMatchObject({
    data: cancelledResult.data,
    replayed: true,
  });
  const activeTask = await f.request(operationUrl, 'GET', f.owner);
  expect(await activeTask.json()).toMatchObject({
    data: { taskId: laterPlan.data.taskId, dueAt: cancelledDue, bucket: 'OVERDUE' },
  });
  expect((await read(url)).items.find((entry) => entry.id === interactionId)).toMatchObject({
    followup: {
      dueAt: rootDue,
      status: 'COMPLETED',
      planFrom: null,
      planned: {
        taskId: laterPlan.data.taskId,
        status: 'OPEN',
        dueAt: cancelledDue,
        cancelledTaskId: null,
        restore: null,
        edit: { taskVersion: 4 },
      },
    },
  });
  expect(await (await f.request(statisticsUrl, 'GET', f.owner)).json()).toMatchObject({
    data: { summary: stats.summary },
  });
  expect((await post(cancelUrl, { ...cancelInput, expectedTaskVersion: 4 })).status).toBe(200);
  const replacement = await post(cancelUrl.replace(/cancel$/, 'complete'), {
    ...newPlan,
    expectedTaskVersion: 5,
    replacementDueAt: latestDue,
  });
  expect(replacement.status, await replacement.clone().text()).toBe(200);
  expect((await post(restoreUrl, { ...restoreInput, expectedTaskVersion: 5 })).status).toBe(409);

  for (const scope of [null, 'ASSIGNED'] as const) {
    const actor = scope ? 'history-assigned-interactions' : 'history-no-interactions';
    await f.seed(actor);
    const grants = [
      ['customer.read', 'AGENCY'],
      ['policy.read', 'AGENCY'],
      ['renewal.read', 'AGENCY'],
      ...(scope ? [['interaction.read', scope]] : []),
    ];
    await f.db.batch(
      grants.map(([permission, grantScope]) =>
        f.db
          .prepare(
            'INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,?)',
          )
          .bind(crypto.randomUUID(), 'membership-' + actor, permission, grantScope),
      ),
    );
    const { items } = await read(url, (await f.session(actor)).cookie);
    expect(items.map((entry) => entry.kind)).toEqual(['POLICY']);
  }
}, 120000);
it('uses a stable history boundary and rejects cursors for another customer or account', async () => {
  const paginated = 'history-paginated';
  const url = `/api/customers/${paginated}/history`;
  await f.customer(paginated);
  for (let i = 0; i < 23; i++) await f.policy(`history-page-${i}`, paginated);
  const first = await read(url);
  expect(first.items).toHaveLength(20);
  expect(first.nextCursor).toBeTruthy();
  const query = '?' + new URLSearchParams({ cursor: first.nextCursor! });
  const next = await read(url + query);
  expect(next.items).toHaveLength(3);
  expect(next.nextCursor).toBeNull();
  expect(new Set([...first.items, ...next.items].map((entry) => entry.id)).size).toBe(23);
  for (const [target, cookie] of [
    [path, f.owner],
    [url, f.member],
  ] as const)
    expect((await f.request(target + query, 'GET', cookie)).status).toBe(400);
});
