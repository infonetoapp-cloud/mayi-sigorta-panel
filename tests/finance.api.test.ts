// @vitest-environment node
import { writeFinance } from '../src/server/finance/service';
import { resolveAuthenticatedUserContext } from '../src/server/auth/identity';
import { verifyFinanceRecovery } from '../scripts/recovery/finance-data-proof';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { customerCoverageFixture } from './support/customer-coverage-fixture';
import type { FinanceResult, FinanceDetail, FinancePage } from '../src/shared/finance';
let f: Awaited<ReturnType<typeof customerCoverageFixture>>,
  serial = 0;
async function data<T>(r: Response, status = 200): Promise<T> {
  expect(r.status, await r.clone().text()).toBe(status);
  return ((await r.json()) as { data: T }).data;
}
async function write(body: unknown, key = crypto.randomUUID(), cookie = f.owner) {
  return f.request('/api/finance/commands', 'POST', cookie, body, await f.csrf(cookie), {
    'Idempotency-Key': key,
  });
}
async function create(displayName?: string) {
  const n = ++serial;
  await f.customer('f-c' + n, undefined, displayName);
  await f.policy('f-p' + n, 'f-c' + n);
  const body = {
    kind: 'CREATE',
    policyId: 'f-p' + n,
    expectedPolicyVersion: 1,
    amount: '100.00',
    dueDate: f.day(-1),
    method: 'DEFERRED',
  };
  return { body, result: await data<FinanceResult>(await write(body)) };
}
async function detail(id: string, cookie = f.owner) {
  return data<FinanceDetail>(await f.request('/api/finance/receivables/' + id, 'GET', cookie));
}
async function state() {
  const r = [];
  for (const table of [
    'finance_receivables',
    'finance_entries',
    'finance_revisions',
    'operation_receipts',
    'audit_events',
  ])
    r.push((await f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results);
  return JSON.stringify(r);
}
beforeAll(async () => {
  f = await customerCoverageFixture();
}, 180000);
afterAll(async () => {
  await f?.mf.dispose();
});
it('persists a retried adjustment without undoing the newer due date', async () => {
  const { body, result } = await create();
  const member = await f.editingMember('finance-editor-retry', 'finance', true);
  const edit = {
    kind: 'ADJUST',
    receivableId: result.receivableId,
    expectedVersion: 1,
    amount: body.amount,
    reasonCode: 'DUE_DATE_CHANGED',
  };
  const newDue = f.day(10);
  await data(await write({ ...edit, dueDate: newDue }));
  const stale = { ...edit, reasonCode: 'DATA_ERROR', amount: '1250.50', dueDate: body.dueDate };
  expect((await write(stale, crypto.randomUUID(), member)).status).toBe(409);
  const { receivable } = await detail(result.receivableId, member);
  await data(
    await write(
      { ...stale, expectedVersion: receivable.version, dueDate: receivable.dueDate },
      crypto.randomUUID(),
      member,
    ),
  );
  expect((await detail(result.receivableId)).receivable).toMatchObject({
    version: 3,
    amountMinor: 125050,
    dueDate: newDue,
  });
});
it('explicitly records an agency receivable without treating cash or a policy premium as collected', async () => {
  const c = await create(),
    d = await detail(c.result.receivableId);
  expect(d.receivable).toMatchObject({
    amountMinor: 10000,
    collectedMinor: 0,
    remainingMinor: 10000,
    state: 'OVERDUE',
    version: 1,
    method: 'DEFERRED',
  });
  expect(d.entries).toEqual([]);
  expect(d.revisions).toHaveLength(1);
  const key = crypto.randomUUID(),
    fresh = { ...c.body, policyId: 'cash-policy', method: 'CASH' };
  await f.policy(fresh.policyId, d.receivable.customerId);
  const first = await data(await write(fresh, key));
  expect(await data(await write(fresh, key))).toEqual(first);
  expect(
    (await f.db.prepare('SELECT count(*) n FROM finance_entries').first<{ n: number }>())!.n,
  ).toBe(0);
  expect((await write({ ...fresh, amount: '101.00' }, key)).status).toBe(409);
});
it('protects against competing debts even with different dates, methods or amounts', async () => {
  const { body } = await create();
  await f.customer('same-c');
  await f.policy('same-p', 'same-c');
  const command = { ...body, policyId: 'same-p' };
  const attempts = await Promise.all([
    write(command),
    write({ ...command, dueDate: f.day(3), method: 'CARD', amount: '200' }),
  ]);
  expect(attempts.map((a) => a.status).sort()).toEqual([200, 409]);
  expect((await write({ ...command, allowDuplicate: true })).status).toBe(409);
  expect(
    await f.db
      .prepare("SELECT count(*) n FROM finance_receivables WHERE policy_id='same-p'")
      .first(),
  ).toEqual({ n: 1 });
});
it('supports partial collection with exact replay and rejects overpayment or a future collection date without effects', async () => {
  const { result } = await create(),
    key = crypto.randomUUID(),
    body = {
      kind: 'COLLECT',
      receivableId: result.receivableId,
      expectedVersion: 1,
      amount: '30.00',
      receivedDate: f.today,
      method: 'BANK',
    };
  const first = await data<FinanceResult>(await write(body, key));
  expect(await data(await write(body, key))).toEqual(first);
  const d = await detail(result.receivableId);
  expect(d.receivable).toMatchObject({ version: 2, collectedMinor: 3000, remainingMinor: 7000 });
  expect(d.entries).toHaveLength(1);
  const before = await state();
  expect((await write({ ...body, expectedVersion: 2, amount: '70.01' })).status).toBe(400);
  expect((await write({ ...body, expectedVersion: 2, receivedDate: f.day(1) })).status).toBe(400);
  expect(await state()).toBe(before);
});
it('keeps corrections and full reversals as immutable history and permits void only after net collections are zero', async () => {
  const { result } = await create(),
    id = result.receivableId;
  const payment = await data<FinanceResult>(
    await write({
      kind: 'COLLECT',
      receivableId: id,
      expectedVersion: 1,
      amount: '30.00',
      receivedDate: f.today,
      method: 'CASH',
    }),
  );
  expect(
    (await write({ kind: 'VOID', receivableId: id, expectedVersion: 2, reasonCode: 'DUPLICATE' }))
      .status,
  ).toBe(409);
  expect(
    (
      await write({
        kind: 'ADJUST',
        receivableId: id,
        expectedVersion: 2,
        amount: '29.99',
        dueDate: f.today,
        reasonCode: 'DATA_ERROR',
      })
    ).status,
  ).toBe(400);
  await data(
    await write({
      kind: 'ADJUST',
      receivableId: id,
      expectedVersion: 2,
      amount: '120.00',
      dueDate: f.day(10),
      reasonCode: 'DUE_DATE_CHANGED',
    }),
  );
  await data(
    await write({
      kind: 'REVERSE',
      receivableId: id,
      expectedVersion: 3,
      entryId: payment.entryId,
      reasonCode: 'DATA_ERROR',
    }),
  );
  let d = await detail(id);
  expect(d.receivable).toMatchObject({
    version: 4,
    collectedMinor: 0,
    remainingMinor: 12000,
    state: 'OPEN',
  });
  expect(d.entries).toHaveLength(2);
  expect(d.revisions.map((r) => r.amountMinor)).toEqual([12000, 10000]);
  expect(
    (
      await write({
        kind: 'REVERSE',
        receivableId: id,
        expectedVersion: 4,
        entryId: payment.entryId,
        reasonCode: 'DATA_ERROR',
      })
    ).status,
  ).toBe(409);
  await expect(
    f.db.prepare('DELETE FROM finance_entries WHERE id=?').bind(payment.entryId).run(),
  ).rejects.toThrow('FINANCE_HISTORY_IMMUTABLE');
  await data(
    await write({ kind: 'VOID', receivableId: id, expectedVersion: 4, reasonCode: 'DUPLICATE' }),
  );
  d = await detail(id);
  expect(d.receivable.state).toBe('VOIDED');
  expect(d.receivable.remainingMinor).toBe(0);
  expect(d.revisions[0]?.reasonCode).toBe('DUPLICATE');
});
it('does not infer finance authority from agency customer/policy access and enforces parent ASSIGNED and HEALTH boundaries', async () => {
  const { result } = await create(),
    url = '/api/finance/receivables/' + result.receivableId;
  expect((await f.request(url, 'GET', f.member)).status).toBe(403);
  await f.db
    .prepare(
      "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES('f-read','membership-coverage-a','finance.read','UNSCOPED')",
    )
    .run();
  expect((await f.request(url, 'GET', f.member)).status).toBe(403);
  await f.db
    .prepare("UPDATE membership_permissions SET finance_approved=1 WHERE id='f-read'")
    .run();
  expect((await f.request(url, 'GET', f.member)).status).toBe(200);
  const viewOnly = await data<FinancePage>(
    await f.request('/api/finance/search', 'POST', f.member, { q: 'f-c' }, await f.csrf(f.member)),
  );
  expect(viewOnly.canManage).toBe(false);
  expect(viewOnly.matches).toBeUndefined();
  expect(
    (
      await write(
        {
          kind: 'COLLECT',
          receivableId: result.receivableId,
          expectedVersion: 1,
          amount: '1.00',
          receivedDate: f.today,
          method: 'CASH',
        },
        crypto.randomUUID(),
        f.member,
      )
    ).status,
  ).toBe(403);
  await f.db
    .prepare(
      "DELETE FROM membership_permissions WHERE membership_id='membership-coverage-a' AND permission_code NOT IN ('finance.read','customer.read','policy.read')",
    )
    .run();
  await f.db
    .prepare(
      "UPDATE membership_permissions SET scope='ASSIGNED' WHERE membership_id='membership-coverage-a' AND permission_code LIKE 'policy.%'",
    )
    .run();
  expect((await f.request(url, 'GET', f.member)).status).toBe(404);
  const parent = await detail(result.receivableId);
  await f.db
    .prepare(
      "UPDATE customers SET assignee_membership_id='membership-coverage-a',version=version+1 WHERE id=?",
    )
    .bind(parent.receivable.customerId)
    .run();
  expect((await f.request(url, 'GET', f.member)).status).toBe(200);
  await f.db
    .prepare(
      "UPDATE customers SET assignee_membership_id='membership-coverage-owner',version=version+1 WHERE id=?",
    )
    .bind(parent.receivable.customerId)
    .run();

  await f.db
    .prepare(
      "UPDATE membership_permissions SET scope='AGENCY' WHERE membership_id='membership-coverage-a' AND permission_code LIKE 'policy.%'",
    )
    .run();
  await f.customer('f-health');
  await f.policy('f-health-p', 'f-health', 'health');
  expect(
    (
      await write({
        kind: 'CREATE',
        policyId: 'f-health-p',
        expectedPolicyVersion: 1,
        amount: '100.00',
        dueDate: f.today,
        method: 'DEFERRED',
      })
    ).status,
  ).toBe(404);
  await f.seed('f-foreign', 'OWNER', false, 'f-other-agency');
  const foreign = (await f.session('f-foreign')).cookie;
  expect((await f.request(url, 'GET', foreign)).status).toBe(404);
});
it('has one winner for concurrent collections and rolls back the balance, receipt and entry if the final audit fails', async () => {
  const { result } = await create(),
    body = {
      kind: 'COLLECT',
      receivableId: result.receivableId,
      expectedVersion: 1,
      amount: '60.00',
      receivedDate: f.today,
      method: 'BANK',
    };
  const employee = await f.editingMember('finance-other-worker', 'finance');
  const rs = await Promise.all([write(body), write(body, crypto.randomUUID(), employee)]);
  expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await detail(result.receivableId)).receivable.collectedMinor).toBe(6000);
  const before = await state();
  await f.db
    .prepare(
      "CREATE TRIGGER f_audit_fail BEFORE INSERT ON audit_events WHEN NEW.action='finance.collect' BEGIN SELECT RAISE(ABORT,'FINAL_AUDIT_FAILED'); END",
    )
    .run();
  try {
    expect((await write({ ...body, expectedVersion: 2, amount: '10.00' })).status).toBe(500);
    expect(await state()).toBe(before);
  } finally {
    await f.db.prepare('DROP TRIGGER f_audit_fail').run();
  }
});
it('uses bounded filter-bound cursors and currency-separated totals instead of totals from the loaded page', async () => {
  await create();
  await create();
  const page = await data<FinancePage>(
    await f.request('/api/finance/receivables?view=ALL&limit=1', 'GET', f.owner),
  );
  expect(page.items).toHaveLength(1);
  expect(page.nextCursor).toBeTruthy();
  expect(page.totals[0]!.amountMinor).toBeGreaterThan(page.items[0]!.amountMinor);
  const cursor = encodeURIComponent(page.nextCursor!);
  expect(
    (await f.request('/api/finance/receivables?view=OPEN&limit=1&cursor=' + cursor, 'GET', f.owner))
      .status,
  ).toBe(400);
  expect(
    (await f.request('/api/finance/receivables?view=ALL&limit=1&cursor=' + cursor, 'GET', f.owner))
      .status,
  ).toBe(200);
  const q = await data<FinancePage>(
    await f.request('/api/finance/receivables?q=f-p&view=ALL', 'GET', f.owner),
  );
  expect(q.items.length).toBeGreaterThan(0);
  await f.customer('finance-eur-c');
  await f.policy('finance-eur-p', 'finance-eur-c');
  await f.db
    .prepare("UPDATE policies SET currency='EUR',version=version+1 WHERE id='finance-eur-p'")
    .run();
  await data(
    await write({
      kind: 'CREATE',
      policyId: 'finance-eur-p',
      expectedPolicyVersion: 2,
      amount: '12.50',
      dueDate: f.today,
      method: 'DEFERRED',
    }),
  );
  const currencies = await data<FinancePage>(
    await f.request('/api/finance/receivables?view=ALL', 'GET', f.owner),
  );
  expect(currencies.totals.find((t) => t.currency === 'EUR')).toMatchObject({
    amountMinor: 1250,
    collectedMinor: 0,
    remainingMinor: 1250,
  });
  expect(currencies.totals.find((t) => t.currency === 'TRY')?.amountMinor).toBeGreaterThan(1250);
  const before = await state();
  expect(
    (
      await write({
        kind: 'CREATE',
        policyId: 'finance-eur-p',
        expectedPolicyVersion: 2,
        amount: '1.00',
        dueDate: '2026-02-30',
        method: 'CASH',
      })
    ).status,
  ).toBe(400);
  expect(await state()).toBe(before);
  expect(
    (
      await data<FinancePage>(
        await f.request('/api/finance/receivables?q=%25&view=ALL', 'GET', f.owner),
      )
    ).items,
  ).toEqual([]);
});

it('rolls back a live authority change inside the final batch and refuses missing CSRF before writing', async () => {
  const { result } = await create(),
    command = {
      kind: 'COLLECT' as const,
      receivableId: result.receivableId,
      expectedVersion: 1,
      amount: '1.00',
      receivedDate: f.today,
      method: 'BANK' as const,
    };
  const beforeCsrf = await state();
  expect(
    (
      await f.request('/api/finance/commands', 'POST', f.owner, command, undefined, {
        'Idempotency-Key': crypto.randomUUID(),
      })
    ).status,
  ).toBe(403);
  expect(await state()).toBe(beforeCsrf);
  await f.seed('finance-race');
  for (const code of ['finance.read', 'finance.manage', 'customer.read', 'policy.read'])
    await f.db
      .prepare(
        'INSERT INTO membership_permissions(id,membership_id,permission_code,scope,finance_approved) VALUES(?,?,?,?,?)',
      )
      .bind(
        crypto.randomUUID(),
        'membership-finance-race',
        code,
        code.startsWith('finance.') ? 'UNSCOPED' : 'AGENCY',
        Number(code.startsWith('finance.')),
      )
      .run();
  const identity = await f.db
    .prepare("SELECT issuer,subject FROM auth_identities WHERE user_id='finance-race'")
    .first<{ issuer: string; subject: string }>();
  const ctx = await resolveAuthenticatedUserContext(f.db, {
    ...identity!,
    assurance: 'NORMAL',
    expiresAt: Date.now() + 60000,
  });
  const before = await state();
  const raced = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (statements: D1PreparedStatement[]) => {
      await f.db
        .prepare(
          "UPDATE agency_memberships SET permission_version=permission_version+1,version=version+1 WHERE id='membership-finance-race'",
        )
        .run();
      return f.db.batch(statements);
    },
  } as D1Database;
  await expect(writeFinance(raced, ctx, command, crypto.randomUUID())).rejects.toMatchObject({
    status: 409,
  });
  expect(await state()).toBe(before);
});
it('records the first installment atomically and tracks an undated balance to zero', async () => {
  await f.customer('parts-c');
  await f.policy('parts-p', 'parts-c');
  const cmd = {
    kind: 'CREATE',
    customerId: 'parts-c',
    policyId: 'parts-p',
    expectedPolicyVersion: 1,
    amount: '12000',
    dueDate: '',
    method: 'DEFERRED',
    initial: { amount: '5000', method: 'BANK', receivedDate: f.today },
  };
  const key = crypto.randomUUID();
  expect((await write({ ...cmd, initial: { ...cmd.initial, amount: '12001' } })).status).toBe(400);
  expect((await write({ ...cmd, customerId: 'different-person' })).status).toBe(404);
  const before = await state();
  await f.db
    .prepare(
      "CREATE TRIGGER initial_audit_fail BEFORE INSERT ON audit_events WHEN NEW.action='finance.create' BEGIN SELECT RAISE(ABORT,'FINAL_AUDIT_FAILED'); END",
    )
    .run();
  try {
    expect((await write(cmd, key)).status).toBe(500);
    expect(await state()).toEqual(before);
  } finally {
    await f.db.prepare('DROP TRIGGER initial_audit_fail').run();
  }
  const first = await data<FinanceResult>(await write(cmd, key));
  expect(await data(await write(cmd, key))).toEqual(first);
  const id = first.receivableId;
  const d = await detail(id);
  expect(d.receivable).toMatchObject({ remainingMinor: 700000, dueDate: '', state: 'PARTIAL' });
  expect(d.entries[0]?.id).toBe(first.entryId);
  for (const due of ['UNDATED', 'OVERDUE']) {
    const page = await data<FinancePage>(
      await f.request('/api/finance/receivables?customerId=parts-c&due=' + due, 'GET', f.owner),
    );
    expect(page.items).toHaveLength(due === 'UNDATED' ? 1 : 0);
  }
  for (const [version, amount, remaining] of [
    [1, '3000', 400000],
    [2, '4000', 0],
  ] as const) {
    await data(
      await write({
        kind: 'COLLECT',
        customerId: 'parts-c',
        policyId: 'parts-p',
        receivableId: id,
        expectedVersion: version,
        amount,
        method: 'CASH',
        receivedDate: f.today,
      }),
    );
    expect((await detail(id)).receivable.remainingMinor).toBe(remaining);
  }
});
it('marks premium changes for review and blocks collection on mismatched currency', async () => {
  const { result, body } = await create();
  const id = result.receivableId;
  const totals = await data<FinancePage>(
    await f.request('/api/finance/receivables?policyId=' + body.policyId, 'GET', f.owner),
  );
  expect(totals.totals[0]?.overdueMinor).toBe(10000);
  const collect = {
    kind: 'COLLECT',
    receivableId: id,
    expectedVersion: 1,
    amount: '1',
    method: 'BANK',
    receivedDate: f.today,
  };
  await f.db
    .prepare(
      'UPDATE policies SET gross_premium_minor=gross_premium_minor+100,version=version+1 WHERE id=?',
    )
    .bind(body.policyId)
    .run();
  expect((await detail(id)).receivable.review).toBe('PREMIUM');
  const desk = await data<FinancePage>(
    await f.request(
      '/api/finance/receivables?view=OPEN&desk=1&policyId=' + body.policyId,
      'GET',
      f.owner,
    ),
  );
  expect(desk.items).toMatchObject([{ id, review: 'PREMIUM' }]);
  expect(desk.totals).toEqual([]);
  expect(desk.matches?.policies).toEqual([]);
  expect((await write(collect)).status).toBe(409);
  await data(
    await write({
      kind: 'ADJUST',
      expectedVersion: 1,
      expectedPolicyVersion: 2,
      receivableId: id,
      dueDate: '',
      amount: '110',
      reasonCode: 'CUSTOMER_AGREED',
    }),
  );
  expect((await detail(id)).receivable.review).toBeNull();
  await f.db
    .prepare("UPDATE policies SET currency='EUR',version=version+1 WHERE id=?")
    .bind(body.policyId)
    .run();
  expect((await detail(id)).receivable.review).toBe('BLOCKED');
  expect((await write({ ...collect, expectedVersion: 2 })).status).toBe(409);
});
it('retains the debt after policy cancellation, disallows further payments and allows reconciliation', async () => {
  const { result, body } = await create();
  const path = '/api/policies/' + body.policyId;
  const context = await data<{ policyVersion: number; targetSetFingerprint: string }>(
    await f.request(path + '/cancellation-context', 'GET', f.owner),
  );
  await data(
    await f.request(
      path + '/cancel',
      'POST',
      f.owner,
      {
        expectedPolicyVersion: context.policyVersion,
        targetSetFingerprint: context.targetSetFingerprint,
        cancellationDate: f.today,
        reasonCode: 'CUSTOMER_REQUEST',
        reasonNotes: null,
      },
      await f.csrf(f.owner),
      { 'idempotency-key': crypto.randomUUID() },
    ),
  );
  const id = result.receivableId;
  expect((await detail(id)).receivable).toMatchObject({
    review: 'INACTIVE',
    remainingMinor: 10000,
  });
  expect(
    (
      await write({
        kind: 'COLLECT',
        expectedVersion: 1,
        receivableId: id,
        amount: '1',
        method: 'CASH',
        receivedDate: f.today,
      })
    ).status,
  ).toBe(409);
  await data(
    await write({
      kind: 'VOID',
      expectedVersion: 1,
      receivableId: id,
      reasonCode: 'CUSTOMER_AGREED',
    }),
  );
  expect((await detail(id)).receivable.remainingMinor).toBe(0);
});
const record = async (result: FinanceResult, amount: string, user = f.owner) =>
  data<FinanceResult>(
    await write(
      {
        kind: 'COLLECT',
        receivableId: result.receivableId,
        expectedVersion: result.version,
        amount,
        receivedDate: f.today,
        method: 'BANK',
      },
      crypto.randomUUID(),
      user,
    ),
  );
async function list(policy: string, query: string) {
  return data<FinancePage>(
    await f.request('/api/finance/receivables?policyId=' + policy + '&' + query, 'GET', f.owner),
  );
}
it('requires explicit confirmation between employees, protects corrections and preserves the new due date', async () => {
  const { result } = await create();
  const a = await f.editingMember('clerk-one', 'finance'),
    b = await f.editingMember('clerk-two', 'finance');
  const first = await record(result, '30', a);
  const cmd = {
    kind: 'COLLECT',
    receivableId: result.receivableId,
    expectedVersion: 2,
    amount: '30',
    receivedDate: f.today,
    method: 'BANK',
    nextDueDate: f.day(5),
  };
  const dup = await write(cmd, crypto.randomUUID(), b);
  expect(dup.status).toBe(409);
  expect(await dup.json()).toMatchObject({
    error: { code: 'POSSIBLE_DUPLICATE', duplicate: { id: first.entryId } },
  });
  expect((await detail(result.receivableId)).receivable.remainingMinor).toBe(7000);
  for (const c of [
    { kind: 'ADJUST', amount: '70', dueDate: '', reasonCode: 'DUE_DATE_CHANGED' },
    { kind: 'REVERSE', entryId: first.entryId, reasonCode: 'DATA_ERROR' },
  ])
    expect(
      (
        await write(
          { ...c, expectedVersion: 2, receivableId: result.receivableId },
          crypto.randomUUID(),
          b,
        )
      ).status,
    ).toBe(403);
  const key = crypto.randomUUID(),
    confirmed = { ...cmd, confirmEntryId: first.entryId, referenceHash: 'a'.repeat(64) };
  await data(await write(confirmed, key, b));
  await data(await write(confirmed, key, b));
  expect((await detail(result.receivableId)).receivable).toMatchObject({
    remainingMinor: 4000,
    dueDate: f.day(5),
  });
  const again = await write({ ...confirmed, amount: '1', expectedVersion: 3 });
  expect(await again.json()).toMatchObject({ error: { code: 'REFERENCE_USED' } });
  expect((await detail(result.receivableId)).entries).toHaveLength(2);
});
it('shows payments on receipt date including closed debts and separates reversals', async () => {
  const { result, body } = await create();
  const id = result.receivableId;
  const initial = await record(result, '30');
  const closed = await record(initial, '70');
  expect((await list(body.policyId, 'view=OPEN&due=TODAY')).items).toHaveLength(0);
  const url = '/api/finance/activity?from=' + f.today + '&to=' + f.today;
  const activity = () =>
    f
      .request(url, 'GET', f.owner)
      .then((r) => data<import('../src/shared/finance').FinanceActivity>(r));
  const before = await activity();
  expect(before.items.filter((i) => i.receivableId === id)).toHaveLength(2);
  await data(
    await write({
      kind: 'REVERSE',
      entryId: closed.entryId,
      reasonCode: 'DATA_ERROR',
      receivableId: id,
      expectedVersion: 3,
    }),
  );
  const bank = (await activity()).totals.find((t) => t.method === 'BANK' && t.currency === 'TRY')!;
  expect(bank.reversed).toBe(
    before.totals.find((t) => t.method === 'BANK' && t.currency === 'TRY')!.reversed + 7000,
  );
});
it('keeps open-term policies pending without creating debt, including private search', async () => {
  await f.customer('pending-c');
  await f.policy('pending-p', 'pending-c');
  await f.db
    .prepare(
      "INSERT INTO payment_methods(id,agency_id,code,name,supports_installments,max_installments) VALUES('pending-pay','agency-auth-test','OPEN_TERM','Açık vade',0,12)",
    )
    .run();
  await f.db
    .prepare("UPDATE policies SET payment_method_id='pending-pay' WHERE id='pending-p'")
    .run();
  const pending = () =>
    f
      .request('/api/finance/pending', 'GET', f.owner)
      .then((r) => data<import('../src/shared/finance').FinancePending>(r));
  expect((await pending()).items.some((i) => i.policyId === 'pending-p')).toBe(true);
  const desk = await data<FinancePage>(
    await f.request('/api/finance/receivables?desk=1&limit=50', 'GET', f.owner),
  );
  expect(desk.matches?.policies.map((p) => p.policyId)).toEqual(['pending-p']);
  expect((await list('pending-p', 'view=ALL')).items).toHaveLength(0);
  const command = {
    kind: 'CREATE',
    method: 'DEFERRED',
    policyId: 'pending-p',
    expectedPolicyVersion: 1,
    dueDate: '',
    amount: '100',
  };
  expect((await list('pending-p', 'view=ALL')).hasPending).toBe(true);
  const emp = await f.editingMember('pending-employee', 'finance');
  expect((await write({ ...command, amount: '99' }, crypto.randomUUID(), emp)).status).toBe(403);
  await data(await write(command, crypto.randomUUID(), emp));
  expect((await pending()).items).toHaveLength(0);
  expect((await list('pending-p', 'view=ALL')).hasPending).toBe(false);
  expect((await f.request('/api/finance/search', 'POST', emp, { q: 'abc' })).status).toBe(403);
  await data(await f.request('/api/finance/search', 'POST', emp, { q: 'abc' }, await f.csrf(emp)));
});
it.each([
  ['30', null, 0],
  ['20', 'CREDIT', 1000],
] as const)(
  'settles cancelled policy at %s without invalidating money received',
  async (amount, review, creditMinor) => {
    const { result, body } = await create();
    await record(result, '30');
    const path = '/api/policies/' + body.policyId;
    const context = await data<{ policyVersion: number; targetSetFingerprint: string }>(
      await f.request(path + '/cancellation-context', 'GET', f.owner),
    );
    await data(
      await f.request(
        path + '/cancel',
        'POST',
        f.owner,
        {
          expectedPolicyVersion: context.policyVersion,
          targetSetFingerprint: context.targetSetFingerprint,
          cancellationDate: f.today,
          reasonCode: 'CUSTOMER_REQUEST',
          reasonNotes: null,
        },
        await f.csrf(f.owner),
        { 'idempotency-key': crypto.randomUUID() },
      ),
    );
    const id = result.receivableId;
    expect((await list(body.policyId, 'view=OPEN&due=OVERDUE')).items).toHaveLength(0);
    expect((await list(body.policyId, 'view=ALL')).totals[0]?.overdueMinor).toBe(0);
    expect((await list(body.policyId, 'view=REVIEW')).items[0]?.id).toBe(id);
    await data(
      await write({
        kind: 'ADJUST',
        settle: true,
        expectedPolicyVersion: (await detail(id)).receivable.policyVersion,
        receivableId: id,
        expectedVersion: 2,
        amount,
        dueDate: '',
        reasonCode: 'CUSTOMER_AGREED',
      }),
    );
    const d = await detail(id);
    expect(d.receivable).toMatchObject({
      remainingMinor: 0,
      collectedMinor: 3000,
      creditMinor,
      review,
    });
    expect(d.entries).toHaveLength(1);
  },
);
it('denies non-financial staff access to incoming and pending lists', async () => {
  const unprivileged = await f.editingMember('non-finance-reviewer', 'claim');
  for (const path of ['activity?from=' + f.today + '&to=' + f.today, 'pending'])
    expect((await f.request('/api/finance/' + path, 'GET', unprivileged)).status).toBe(403);
});
it('retrospectively verifies ledger balances and rejects rehashed historical corruption loaded before triggers', async () => {
  const query = async (sql: string) => (await f.db.prepare(sql).all()).results;
  await expect(verifyFinanceRecovery(query)).resolves.toBeUndefined();
  await f.db.prepare('DROP TRIGGER finance_entry_no_update').run();
  const e = await f.db
    .prepare("SELECT id,amount_minor FROM finance_entries WHERE kind='PAYMENT' LIMIT 1")
    .first<{ id: string; amount_minor: number }>();
  try {
    await f.db
      .prepare('UPDATE finance_entries SET amount_minor=amount_minor+1 WHERE id=?')
      .bind(e!.id)
      .run();
    await expect(verifyFinanceRecovery(query)).rejects.toThrow();
  } finally {
    await f.db
      .prepare('UPDATE finance_entries SET amount_minor=? WHERE id=?')
      .bind(e!.amount_minor, e!.id)
      .run();
  }
});

it('searches the full length on D1 and applies the same literal filter to the finance total', async () => {
  const ascii = 'a'.repeat(80);
  const punctuation = '%_\\';
  const escaped = punctuation.repeat(26) + 'XY';
  const { result } = await create(ascii + ' ' + escaped);
  await create(ascii.slice(0, 79) + 'b ' + escaped.replaceAll('%', '!'));
  for (const q of [ascii.toUpperCase(), escaped, punctuation]) {
    const page = await data<FinancePage>(
      await f.request(
        '/api/finance/receivables?view=ALL&q=' + encodeURIComponent(q),
        'GET',
        f.owner,
      ),
    );
    expect(page.items.map((item) => item.id)).toEqual([result.receivableId]);
    expect(page.totals).toEqual([
      {
        currency: 'TRY',
        amountMinor: 10000,
        collectedMinor: 0,
        remainingMinor: 10000,
        overdueMinor: 10000,
        todayMinor: 0,
        undatedMinor: 0,
      },
    ]);
  }
  expect(
    (await f.request('/api/finance/receivables?q=' + ascii + 'a', 'GET', f.owner)).status,
  ).toBe(400);
});
it('keeps legacy paid debt outside review even without a stored premium snapshot', async () => {
  const { result, body } = await create();
  await record(result, '100');
  await f.db
    .prepare(
      'UPDATE finance_receivables SET version=version+1,policy_premium_minor=NULL WHERE id=?',
    )
    .bind(result.receivableId)
    .run();
  expect((await list(body.policyId, 'view=COLLECTED')).items[0]?.review).toBeNull();
  expect((await list(body.policyId, 'view=REVIEW')).items).toHaveLength(0);
});

it('finds a first payment by part of a name and separates other policies from real balances', async () => {
  const user = await f.editingMember('search-clerk', 'finance');
  const search = async (q: string, params: Record<string, string> = {}, cookie = user) =>
    data<FinancePage>(
      await f.request(
        '/api/finance/search',
        'POST',
        cookie,
        { q, ...params },
        await f.csrf(cookie),
      ),
    );
  await f.customer('first-match', undefined, 'Şükrü Yıldız');
  await f.customer('no-policy', undefined, 'Çağrı Kılıç');
  await f.policy('match-first', 'first-match');
  await f.policy('match-second', 'first-match');
  await f.policy('match-archived', 'first-match', 'kasko', { archived: true });
  const before = await state();
  for (const q of ['suk', 'YILD', 'ŞÜKRÜ  yı']) {
    const result = await search(q);
    expect(result.items).toEqual([]);
    expect(result.totals).toEqual([]);
    expect(result.matches?.policies.map((p) => p.policyId)).toEqual([
      'match-first',
      'match-second',
    ]);
  }
  expect((await search('cagri')).matches?.customers).toEqual([
    { customerId: 'no-policy', customerName: 'Çağrı Kılıç' },
  ]);
  expect((await search('suk', { customerId: 'no-policy' })).matches?.policies).toEqual([]);
  expect((await search('suk', { branchId: 'wrong' })).matches?.policies).toEqual([]);
  expect((await search('suk', { due: 'TODAY' })).matches).toBeUndefined();
  expect((await search('%')).matches?.policies).toEqual([]);
  expect(await state()).toEqual(before);
  const res = await data<FinanceResult>(
    await write(
      {
        kind: 'CREATE',
        policyId: 'match-first',
        expectedPolicyVersion: 1,
        amount: '100',
        dueDate: '',
        method: 'DEFERRED',
      },
      crypto.randomUUID(),
      user,
    ),
  );
  const open = await search('yildiz');
  expect(open.items.map((p) => p.id)).toEqual([res.receivableId]);
  expect(open.matches?.policies.map((p) => p.policyId)).toEqual(['match-second']);
  await record(res, '100');
  const closed = await search('yildiz');
  expect(closed.items).toEqual([]);
  expect(closed.matches?.policies.map((p) => [p.policyId, p.state])).toEqual([
    ['match-second', 'NEW'],
    ['match-first', 'PAID'],
  ]);
  expect((await search('match-first', { view: 'ALL' })).matches?.policies).toEqual([]);
  await f.db
    .prepare(
      "UPDATE membership_permissions SET scope='ASSIGNED' WHERE membership_id='membership-search-clerk' AND permission_code='customer.read'",
    )
    .run();
  expect((await search('suk')).matches).toEqual({ policies: [], customers: [], more: false });
  expect((await search('cagri')).matches?.customers).toEqual([]);
});

it('takes payments today before both the policy start and the due date', async () => {
  const clerk = await f.editingMember('early-payment-clerk', 'finance');
  await f.customer('early-c', undefined, 'Özgür Güneş');
  await f.policy('early-p', 'early-c', 'kasko', { start: f.day(5), end: f.day(370) });
  const dueDate = f.day(30);
  const find = async () =>
    data<FinancePage>(
      await f.request(
        '/api/finance/search',
        'POST',
        clerk,
        { q: 'gun', desk: '1' },
        await f.csrf(clerk),
      ),
    );
  expect((await find()).matches?.policies[0]?.policyId).toBe('early-p');
  const first = await data<FinanceResult>(
    await write(
      {
        kind: 'CREATE',
        method: 'DEFERRED',
        policyId: 'early-p',
        customerId: 'early-c',
        expectedPolicyVersion: 1,
        amount: '100',
        dueDate,
        initial: { amount: '25', method: 'CASH', receivedDate: f.today },
      },
      crypto.randomUUID(),
      clerk,
    ),
  );
  expect((await find()).items[0]).toMatchObject({
    dueDate,
    remainingMinor: 7500,
    state: 'PARTIAL',
  });
  const second = await record(first, '15', clerk);
  expect((await find()).items[0]).toMatchObject({
    dueDate,
    remainingMinor: 6000,
    state: 'PARTIAL',
  });
  await record(second, '60', clerk);
  expect((await find()).matches?.policies[0]?.state).toBe('PAID');
  const paid = await detail(first.receivableId, clerk);
  expect(paid.receivable).toMatchObject({
    remainingMinor: 0,
    collectedMinor: 10000,
    state: 'COLLECTED',
  });
  expect(paid.entries.map((e) => e.receivedDate)).toEqual([f.today, f.today, f.today]);
});

it('paginates open debts, first payments, paid policies and namesakes without hiding late matches', async () => {
  const clerk = await f.editingMember('desk-clerk', 'finance');
  for (const name of ['desk-c', 'desk-b', 'desk-alone'])
    await f.customer(name, undefined, 'Çiğdem Şahin');
  for (let i = 0; i < 24; i++) await f.policy('desk-p-' + i, i % 2 ? 'desk-c' : 'desk-b');
  const createDebt = async (i: number) =>
    data<FinanceResult>(
      await write(
        {
          kind: 'CREATE',
          method: 'DEFERRED',
          policyId: 'desk-p-' + i,
          expectedPolicyVersion: 1,
          amount: '100',
          dueDate: f.day(30),
        },
        crypto.randomUUID(),
        clerk,
      ),
    );
  const open = await createDebt(0),
    paid = await createDebt(1);
  await record(paid, '100', clerk);
  const search = async (extra: Record<string, string> = {}) =>
    f.request(
      '/api/finance/search',
      'POST',
      clerk,
      { desk: '1', q: 'cig', limit: '5', ...extra },
      await f.csrf(clerk),
    );
  const read = async (extra: Record<string, string> = {}) => data<FinancePage>(await search(extra));
  const before = await state(),
    seen: string[] = [];
  let page = await read();
  expect(page.items).toMatchObject([
    { id: open.receivableId, dueDate: f.day(30), remainingMinor: 10000 },
  ]);
  expect(page.matches?.policies).toHaveLength(4);
  const boundary = await read({ limit: '1' });
  expect(boundary.items[0]?.id).toBe(open.receivableId);
  expect(boundary.matches?.policies).toHaveLength(0);
  expect(boundary.nextCursor).toBeTruthy();
  expect((await read({ limit: '1', cursor: boundary.nextCursor! })).matches?.policies).toHaveLength(
    1,
  );
  const firstCursor = page.nextCursor!;
  expect((await search({ cursor: firstCursor, q: 'baska' })).status).toBe(400);
  for (let n = 0; n < 8; n++) {
    expect(page.totals).toMatchObject([{ remainingMinor: 10000 }]);
    seen.push(
      ...page.items.map((x) => x.policyId),
      ...page.matches!.policies.map((x) => x.policyId),
      ...page.matches!.customers.map((x) => x.customerId),
    );
    if (!page.nextCursor) break;
    page = await read({ cursor: page.nextCursor });
  }
  expect(page.nextCursor).toBeNull();
  expect(seen.sort()).toEqual(
    [...Array.from({ length: 24 }, (_, i) => 'desk-p-' + i), 'desk-alone'].sort(),
  );
  expect((await read({ view: 'COLLECTED', q: 'sah' })).items).toMatchObject([
    { id: paid.receivableId, remainingMinor: 0 },
  ]);
  expect(await state()).toEqual(before);
});

it('keeps a single payment and its own due date when two clerks submit different dates together', async () => {
  const { result } = await create('Eşzamanlı Vade');
  const one = await f.editingMember('desk-race-a', 'finance'),
    two = await f.editingMember('desk-race-b', 'finance');
  const amount = ['25', '15'],
    dates = [f.day(10), f.day(20)];
  const attempts = await Promise.all(
    [one, two].map((cookie, i) =>
      write(
        {
          kind: 'COLLECT',
          receivableId: result.receivableId,
          expectedVersion: 1,
          method: 'CASH',
          receivedDate: f.today,
          amount: amount[i],
          nextDueDate: dates[i],
        },
        crypto.randomUUID(),
        cookie,
      ),
    ),
  );
  expect(attempts.map((x) => x.status).sort()).toEqual([200, 409]);
  const index = attempts.findIndex((x) => x.status === 200);
  const saved = await detail(result.receivableId);
  expect(saved.receivable).toMatchObject({
    version: 2,
    dueDate: dates[index],
    remainingMinor: 10000 - Number(amount[index]) * 100,
  });
  expect(saved.entries).toHaveLength(1);
});
