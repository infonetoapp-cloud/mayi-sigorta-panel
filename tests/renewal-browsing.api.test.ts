// @vitest-environment node
import { beforeAll, afterAll, it, expect } from 'vitest';
import { localAuthFixture } from './support/local-auth-fixture';
import type { RenewalBrowseDetail, RenewalBrowsePage } from '../src/shared/renewal-browsing';
import {
  recoveredCustomersSchema,
  recoveryFollowupResultSchema,
  unrecoveredCustomersSchema,
  renewalAnalysisRecordsSchema,
  renewalAnalysisSummarySchema,
} from '../src/shared/renewal-analysis';
let f: Awaited<ReturnType<typeof localAuthFixture>>, owner: string, member: string, foreign: string;
beforeAll(async () => {
  f = await localAuthFixture();
  await f.seed('browse-owner', 'OWNER');
  await f.seed('browse-member');
  await f.seed('browse-foreign', 'OWNER', false, 'browse-foreign-agency');
  for (const [code, scope] of [
    ['customer.read', 'AGENCY'],
    ['policy.read', 'AGENCY'],
    ['renewal.read', 'AGENCY'],
    ['task.read', 'ASSIGNED'],
  ])
    await f.db
      .prepare(
        'INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,?,?,?)',
      )
      .bind(crypto.randomUUID(), 'membership-browse-member', code, scope)
      .run();
  owner = (await f.session('browse-owner')).cookie;
  member = (await f.session('browse-member')).cookie;
  foreign = (await f.session('browse-foreign')).cookie;
  await f.db.batch([
    f.db.prepare(
      "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id,phone,reference_name) VALUES('browse-c','agency-auth-test','INDIVIDUAL','Işık Örnek','Işık','Örnek','membership-browse-owner','+905550000000','Abdurrahman')",
    ),
    f.db.prepare(
      "INSERT INTO insurers(id,agency_id,code,name) VALUES('browse-i','agency-auth-test','BR','Anadolu Sigorta')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('browse-b','agency-auth-test','BR','Kasko','GENERAL')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('browse-h','agency-auth-test','BRH','Özel Sağlık','HEALTH')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('browse-pr','agency-auth-test','browse-i','browse-b','BR','Kasko')",
    ),
    f.db.prepare(
      "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('browse-phr','agency-auth-test','browse-i','browse-h','BRH','HIDDEN-HEALTH')",
    ),
    f.db.prepare(
      "INSERT INTO payment_methods(id,agency_id,code,name) VALUES('browse-pay','agency-auth-test','BR','Nakit')",
    ),
    f.db.prepare(
      "INSERT INTO external_customer_references(id,agency_id,customer_id,source_namespace,external_key) VALUES('browse-num','agency-auth-test','browse-c','insurer:browse-i','00012345')",
    ),
  ]);
  for (let i = 0; i < 4; i++) {
    await f.db
      .prepare(
        "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'agency-auth-test','browse-c','browse-i',?,?,'browse-pay','membership-browse-owner',?,?,'2026-01-01',?,12345,'TRY')",
      )
      .bind(
        'browse-p' + i,
        i === 3 ? 'browse-phr' : 'browse-pr',
        i === 3 ? 'browse-h' : 'browse-b',
        i === 3 ? 'HIDDEN-HEALTH' : 'POL-' + i,
        'POL' + i,
        '2030-01-0' + (i + 1),
      )
      .run();
    await f.db
      .prepare(
        "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES(?,'agency-auth-test',?,'membership-browse-owner')",
      )
      .bind('browse-r' + i, 'browse-p' + i)
      .run();
  }
  await f.db
    .prepare(
      "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind) VALUES('HIDDEN-PRIVATE-TASK','agency-auth-test','browse-c','browse-r1','RENEWAL_FOLLOWUP','HIDDEN-PRIVATE-TITLE','2026-11-14T09:00:00.000Z','membership-browse-owner','SYSTEM')",
    )
    .run();
  await f.db
    .prepare(
      "UPDATE renewal_opportunities SET state='VOIDED',void_reason_code='TEST_HISTORY',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),closed_by_membership_id='membership-browse-owner',version=version+1 WHERE id='browse-r2'",
    )
    .run();
}, 180000);
afterAll(async () => {
  await f?.mf.dispose();
});
async function list(query = '', cookie = member) {
  const r = await f.request('/api/renewals' + query, 'GET', cookie);
  expect(r.status).toBe(200);
  return ((await r.json()) as { data: RenewalBrowsePage }).data;
}
it('lists and opens shared renewals with no Task or another employee private Task without leaking its fields', async () => {
  const page = await list();
  expect(page.items.map((row) => row.id)).toEqual(['browse-r0', 'browse-r1']);
  const tasks = await f.request('/api/tasks/today', 'GET', member);
  expect(tasks.status).toBe(200);
  expect(((await tasks.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
  for (const id of ['browse-r0', 'browse-r1']) {
    const r = await f.request('/api/renewals/' + id, 'GET', member);
    expect(r.status).toBe(200);
    const data = ((await r.json()) as { data: RenewalBrowseDetail }).data;
    expect(data.insurerCustomerNumber).toBe('00012345');
    expect(data.referenceName).toBe('Abdurrahman');
    const serialized = JSON.stringify(data);
    expect(serialized).not.toMatch(/HIDDEN-PRIVATE|taskId|dueAt|primaryTask|assigneeMembershipId/);
  }
});
it('shows the next follow-up only to readers allowed to see that Task', async () => {
  const ownerPage = await list('', owner);
  const ownerRows = new Map(ownerPage.items.map((row) => [row.id, row]));
  expect(ownerRows.get('browse-r1')).toMatchObject({
    followupDueAt: '2026-11-14T09:00:00.000Z',
    followupKnown: true,
  });
  // The owner sees every Task, so a renewal without one is known to have no follow-up.
  expect(ownerRows.get('browse-r0')?.followupKnown).toBe(true);
  expect(ownerRows.get('browse-r0')?.followupDueAt).toBeUndefined();
  // An ASSIGNED reader cannot tell whether another employee planned one.
  for (const row of (await list()).items) {
    expect(row.followupDueAt).toBeUndefined();
    expect(row.followupKnown).toBe(false);
  }
  const voided = await f.request('/api/renewals/browse-r2', 'GET', member);
  expect(voided.status).toBe(200);
  const closure = ((await voided.json()) as { data: RenewalBrowseDetail }).data.closure;
  expect(closure).toMatchObject({ reason: null, note: null });
  expect(closure?.closedByName).toEqual(expect.any(String));
});
it('returns the shared follow-up without widening history or health access', async () => {
  await f.db
    .prepare(
      `INSERT INTO renewal_interactions(id,agency_id,renewal_id,customer_id,outcome,channel,note,occurred_at,actor_user_id,actor_membership_id)
     VALUES('browse-note','agency-auth-test','browse-r1','browse-c','NOTE','OTHER','Örnek görüşme notu','2026-11-14T08:15:00.000Z','browse-owner','membership-browse-owner')`,
    )
    .run();
  const path = '/api/renewals/browse-r1/conversation';
  expect((await f.request(path)).status).toBe(401);
  expect((await f.request(path, 'GET', foreign)).status).toBe(404);
  expect((await f.request('/api/renewals/browse-r3/conversation', 'GET', owner)).status).toBe(404);
  const limited = await f.request(path, 'GET', member);
  expect(limited.status).toBe(200);
  expect(limited.headers.get('Cache-Control')).toContain('no-store');
  expect((await limited.json()) as unknown).toMatchObject({
    data: {
      renewal: { id: 'browse-r1' },
      branches: { available: true, types: [{ label: 'Kasko' }] },
      followup: { taskId: 'HIDDEN-PRIVATE-TASK', taskVersion: 1, renewalId: 'browse-r1' },
      followupUnavailable: false,
      history: null,
    },
  });
  const expected = await f.request(path, 'GET', owner);
  expect(expected.status).toBe(200);
  expect((await expected.json()) as unknown).toMatchObject({
    data: {
      renewal: { id: 'browse-r1' },
      followup: { taskId: 'HIDDEN-PRIVATE-TASK', taskVersion: 1, renewalId: 'browse-r1' },
      history: { interactions: [{ id: 'browse-note', note: 'Örnek görüşme notu' }] },
    },
  });
  await f.db
    .prepare(
      `INSERT INTO membership_permissions (id,membership_id,permission_code,scope)
     VALUES ('browse-history','membership-browse-member','interaction.read','AGENCY')`,
    )
    .run();
  let statements = 0;
  const db = {
    prepare(sql: string) {
      statements++;
      return f.db.prepare(sql);
    },
    batch: f.db.batch.bind(f.db),
    exec: f.db.exec.bind(f.db),
  } as D1Database;
  const allowed = await f.app.fetch(
    new Request('https://panel.mayisigorta.com' + path, {
      headers: { cookie: member },
    }),
    { ...f.env, DB: db },
  );
  expect(allowed.status).toBe(200);
  const data = await allowed.text();
  expect(data).toContain('Örnek görüşme notu');
  expect(data).not.toMatch(/HIDDEN-HEALTH|Özel Sağlık|assigneeMembershipId/);
  expect(JSON.parse(data).data.followup).toMatchObject({ taskId: 'HIDDEN-PRIVATE-TASK' });
  expect(statements).toBeGreaterThan(0);
  expect(statements).toBeLessThan(40);
});
it('finds the exact policy even outside the first page, respecting customer and health scope', async () => {
  const query = '?view=ALL&limit=1&customerId=browse-c&policyId=';
  expect((await list(query + 'browse-p2')).items.map((row) => row.id)).toEqual(['browse-r2']);
  expect((await list(query + 'browse-p3')).items).toEqual([]);
  expect((await list('?view=ALL&customerId=other&policyId=browse-p2')).items).toEqual([]);
});
it('paginates the server dataset in expiry order with filter/actor-bound cursors and date/name filters', async () => {
  const first = await list('?view=ALL&limit=1');
  expect(first.items.map((row) => row.id)).toEqual(['browse-r0']);
  expect(first.nextCursor).toBeTruthy();
  const next = await list('?view=ALL&limit=1&cursor=' + encodeURIComponent(first.nextCursor!));
  expect(next.items.map((row) => row.id)).toEqual(['browse-r1']);
  for (const [query, cookie] of [
    ['?view=OPEN&limit=1', member],
    ['?view=ALL&limit=1&policyId=browse-p1', member],
    ['?view=ALL&limit=1', owner],
  ] as const)
    expect(
      (
        await f.request(
          '/api/renewals' + query + '&cursor=' + encodeURIComponent(first.nextCursor!),
          'GET',
          cookie,
        )
      ).status,
    ).toBe(400);
  expect((await list('?from=2030-01-02&to=2030-01-02')).items.map((row) => row.id)).toEqual([
    'browse-r1',
  ]);
  expect((await list('?q=' + encodeURIComponent('IŞIK'))).items).toHaveLength(2);
  expect((await f.request('/api/renewals?limit=51', 'GET', member)).status).toBe(400);
  expect(
    (await f.request('/api/renewals?from=2030-02-01&to=2030-01-01', 'GET', member)).status,
  ).toBe(400);
});
it('keeps closed and archived history readable and excludes inaccessible agency and HEALTH records', async () => {
  expect((await list('?view=CLOSED')).items.map((row) => row.id)).toEqual(['browse-r2']);
  await f.db
    .prepare(
      "UPDATE policies SET archived_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),archived_by_membership_id='membership-browse-owner',archive_reason='TEST_HISTORY',version=version+1 WHERE id='browse-p2'",
    )
    .run();
  const read = await f.request('/api/renewals/browse-r2', 'GET', member);
  expect(read.status).toBe(200);
  expect(((await read.json()) as { data: RenewalBrowseDetail }).data).toMatchObject({
    isOpen: false,
    parentArchived: true,
    state: 'VOIDED',
  });
  expect((await list('?view=ALL')).items).toHaveLength(3);
  for (const cookie of [owner, member])
    expect((await f.request('/api/renewals/browse-r3', 'GET', cookie)).status).toBe(404);
  expect((await list('?view=ALL', foreign)).items).toEqual([]);
  expect((await f.request('/api/renewals/browse-r0', 'GET', foreign)).status).toBe(404);
});
const analysisPath = '/api/renewals/analysis';
const reportRange = '?period=due&from=2030-01-01&to=2030-01-31';
async function analysisData(query: string, cookie = member) {
  const response = await f.request(analysisPath + query, 'GET', cookie);
  const body = (await response.json()) as { data: unknown };
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  return body.data;
}
it('matches authorized renewal analysis totals and underlying records across due and Istanbul closure dates', async () => {
  const insert = `
    INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
      assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
    VALUES(?,'agency-auth-test','browse-c','browse-i','browse-pr','browse-b','browse-pay','membership-browse-owner',?,?,'2029-03-01',?,?,?)
  `;
  await f.db.batch([
    f.db.prepare(insert).bind('analysis-new', 'NEW-1', 'NEW1', '2031-01-01', 85000, 'USD'),
    f.db.prepare(insert).bind('analysis-p', 'US-1', 'US1', '2030-01-05', 71600, 'USD'),
    f.db.prepare(insert).bind('analysis-unknown', 'UNKNOWN', 'UNKNOWN', '2030-01-06', 12200, 'USD'),
    f.db.prepare(`INSERT INTO operation_receipts(id,agency_id,actor_user_id,actor_membership_id,
      action,idempotency_key,payload_fingerprint,status)
      VALUES('analysis-receipt','agency-auth-test','browse-owner','membership-browse-owner',
      'test.renewal','analysis-key','fingerprint','COMPLETED')`),
    f.db.prepare(`INSERT INTO loss_reasons(id,agency_id,code,name)
      VALUES('analysis-loss','agency-auth-test','OTHER','Başka şirkette poliçe')`),
    f.db.prepare(`INSERT INTO renewal_policy_links(id,agency_id,renewal_id,new_policy_id,
      allocated_new_premium_minor,currency,allocation_operation_id,created_by_membership_id)
      VALUES('analysis-link','agency-auth-test','browse-r0','analysis-new',85000,'USD',
      'analysis-receipt','membership-browse-owner')`),
    f.db.prepare(`UPDATE renewal_opportunities SET state='WON',closed_at='2029-12-31T21:00:00.000Z',
      closed_by_membership_id='membership-browse-owner',version=version+1 WHERE id='browse-r0'`),
    f.db
      .prepare(`UPDATE renewal_opportunities SET state='LOST',closed_at='2029-12-31T20:59:59.999Z',
      closed_by_membership_id='membership-browse-owner',loss_reason_id='analysis-loss',
      loss_reason_notes='PRIVATE-ANALYSIS-NOTE',version=version+1 WHERE id='browse-r1'`),
    f.db.prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,
      closed_by_membership_id,loss_reason_id)
      VALUES('analysis-lost','agency-auth-test','analysis-p','LOST','2030-01-01T20:59:59.999Z',
      'membership-browse-owner','analysis-loss')`),
    f.db
      .prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,closed_by_membership_id)
      VALUES('analysis-unverified','agency-auth-test','analysis-unknown','WON','2030-01-01T21:00:00.000Z','membership-browse-owner')`),
  ]);
  for (const cookie of [owner, member]) {
    const due = renewalAnalysisSummarySchema.parse(await analysisData(reportRange, cookie));
    expect(due.counts).toEqual({
      total: 3,
      won: 1,
      lost: 2,
      open: 0,
      overdue: 0,
      voided: 1,
      unverified: 1,
    });
    expect(due.branchOptions).toEqual([{ id: 'browse-b', name: 'Kasko' }]);
    expect(due.insurerOptions).toEqual([{ id: 'browse-i', name: 'Anadolu Sigorta' }]);
    expect(due.reasons).toEqual([
      {
        id: 'analysis-loss',
        name: 'Başka şirkette poliçe',
        count: 2,
        amounts: [
          { currency: 'TRY', minor: '12345' },
          { currency: 'USD', minor: '71600' },
        ],
      },
    ]);
    expect(due.premiums).toEqual({
      newPremium: [{ currency: 'USD', minor: '85000' }],
      preservedPremium: [{ currency: 'TRY', minor: '12345' }],
      lostPremium: due.reasons[0]!.amounts,
    });
    const drill = renewalAnalysisRecordsSchema.parse(
      await analysisData(reportRange + '&metric=newPremium&currency=USD', cookie),
    );
    expect(drill.items.map(({ id }) => id)).toEqual(['browse-r0']);
    const closed = '?period=closed&from=2030-01-01&to=2030-01-01';
    const closure = renewalAnalysisSummarySchema.parse(await analysisData(closed, cookie));
    expect(closure.counts).toMatchObject({ total: 2, won: 1, lost: 1, open: 0, unverified: 0 });
    const rows = await analysisData(
      closed + '&metric=lost&reason=analysis-loss&branch=browse-b&insurer=browse-i',
      cookie,
    );
    expect(renewalAnalysisRecordsSchema.parse(rows).items).toMatchObject([
      { id: 'analysis-lost', lossReason: 'Başka şirkette poliçe' },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/HIDDEN|PRIVATE-ANALYSIS-NOTE/);
    const reasons = renewalAnalysisRecordsSchema.parse(
      await analysisData(reportRange + '&metric=lost&reason=analysis-loss', cookie),
    );
    expect(reasons.items[0]).toMatchObject({ id: 'browse-r1', lossNote: 'PRIVATE-ANALYSIS-NOTE' });
    const allLost = await analysisData(reportRange + '&metric=lost', cookie);
    expect(JSON.stringify(allLost)).not.toContain('PRIVATE-ANALYSIS-NOTE');
  }
  expect(
    renewalAnalysisSummarySchema.parse(await analysisData(reportRange, foreign)).counts.total,
  ).toBe(0);
  expect((await f.request(analysisPath + reportRange)).status).toBe(401);
  for (const invalid of [
    '&metric=lost&currency=USD',
    '&metric=lostPremium',
    '&period=due',
    '&from=2031-01-01',
  ])
    expect((await f.request(analysisPath + reportRange + invalid, 'GET', member)).status).toBe(400);
});
it('compares the prior calendar window with the same branch, insurer and visibility as its records', async () => {
  await f.db.batch([
    f.db.prepare(`INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
      payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
      gross_premium_minor,currency)
      SELECT 'analysis-prior-' || id,agency_id,customer_id,insurer_id,product_id,branch_id,
        payment_method_id,assignee_membership_id,'PRIOR-' || policy_number,'PRIOR' || normalized_policy_number,
        '2028-01-01','2029-01-01',gross_premium_minor,currency
      FROM policies WHERE id IN ('browse-p0','browse-p3')`),
    f.db.prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,
      closed_by_membership_id,loss_reason_id)
      SELECT id,agency_id,id,'LOST','2028-12-31T21:00:00.000Z','membership-browse-owner','analysis-loss'
      FROM policies WHERE id IN ('analysis-prior-browse-p0','analysis-prior-browse-p3')`),
  ]);
  for (const cookie of [owner, member]) {
    for (const period of ['due', 'closed']) {
      const filters = `?period=${period}&branch=browse-b&insurer=browse-i`;
      const current = renewalAnalysisSummarySchema.parse(
        await analysisData(filters + '&from=2030-01-01&to=2030-01-01', cookie),
      );
      expect(current.branches[0]?.counts.won).toBe(1);
      expect(current.previous).toMatchObject({
        from: '2029-01-01',
        to: '2029-01-01',
        branches: [{ id: 'browse-b', counts: { total: 1, won: 0, lost: 1 } }],
      });
      const detail = renewalAnalysisRecordsSchema.parse(
        await analysisData(
          filters +
            '&from=2029-01-01&to=2029-01-01&metric=' +
            (period === 'due' ? 'total' : 'closed'),
          cookie,
        ),
      );
      expect(detail.items.map(({ id }) => id)).toEqual(['analysis-prior-browse-p0']);
    }
    const unfiltered = renewalAnalysisSummarySchema.parse(await analysisData(reportRange, cookie));
    expect(unfiltered.previous?.branches.map(({ id }) => id)).toEqual(['browse-b']);
    const wrongCompany = renewalAnalysisSummarySchema.parse(
      await analysisData(reportRange + '&insurer=other-company', cookie),
    );
    expect(wrongCompany.previous?.branches).toEqual([]);
  }
  const leap = renewalAnalysisSummarySchema.parse(
    await analysisData('?period=due&from=2028-02-29&to=2028-03-01'),
  );
  expect(leap.previous).toEqual({ from: '2027-02-28', to: '2027-03-01', branches: [] });
  const firstYear = renewalAnalysisSummarySchema.parse(
    await analysisData('?period=due&from=0001-01-01&to=0001-01-02'),
  );
  expect(firstYear.previous).toBeNull();
});
it('counts customers once when a new same-branch policy starts after the prior loss, across insurers', async () => {
  const policy = `INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
    payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
    gross_premium_minor,currency,status)
    VALUES (?,'agency-auth-test',?,?,?,?, 'browse-pay','membership-browse-owner',?,?,?,?,12000,'TRY',?)`;
  const fixtures = [
    [
      'recover-old-one',
      'browse-c',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2024-09-02',
      '2025-09-02',
      'ACTIVE',
    ],
    [
      'recover-old-two',
      'browse-c',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2024-09-03',
      '2025-09-03',
      'ACTIVE',
    ],
    [
      'recover-new-one',
      'browse-c',
      'recover-i',
      'recover-product',
      'browse-b',
      '2026-09-11',
      '2027-09-11',
      'ACTIVE',
    ],
    [
      'recover-new-two',
      'browse-c',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2026-09-21',
      '2027-09-21',
      'ACTIVE',
    ],
    [
      'recover-old-cancel',
      'recover-cancel',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2024-09-03',
      '2025-09-03',
      'ACTIVE',
    ],
    [
      'recover-new-cancel',
      'recover-cancel',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2026-09-12',
      '2027-09-12',
      'ACTIVE',
    ],
    [
      'recover-old-health',
      'recover-health',
      'browse-i',
      'browse-phr',
      'browse-h',
      '2024-09-03',
      '2025-09-03',
      'ACTIVE',
    ],
    [
      'recover-new-health',
      'recover-health',
      'browse-i',
      'browse-phr',
      'browse-h',
      '2026-09-11',
      '2027-09-11',
      'ACTIVE',
    ],
    [
      'recover-old-other',
      'recover-other',
      'browse-i',
      'browse-pr',
      'browse-b',
      '2024-09-03',
      '2025-09-03',
      'ACTIVE',
    ],
    [
      'recover-new-other',
      'recover-other',
      'browse-i',
      'recover-other-pr',
      'recover-other-branch',
      '2026-09-11',
      '2027-09-11',
      'ACTIVE',
    ],
  ] as const;
  await f.db.batch([
    ...['cancel', 'health', 'other'].map((suffix) =>
      f.db
        .prepare(
          `INSERT INTO customers(id,agency_id,type,
      display_name,first_name,last_name,assignee_membership_id) VALUES(?,'agency-auth-test','INDIVIDUAL',
      ?,'Örnek','Ayrı','membership-browse-owner')`,
        )
        .bind('recover-' + suffix, 'Örnek ' + suffix),
    ),
    f.db.prepare(
      "INSERT INTO insurers(id,agency_id,code,name) VALUES('recover-i','agency-auth-test','RCP','Başka Sigorta')",
    ),
    f.db.prepare(`INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name)
      VALUES('recover-product','agency-auth-test','recover-i','browse-b','RCP','Kasko')`),
    f.db.prepare(`INSERT INTO insurance_branches(id,agency_id,code,name,data_classification)
      VALUES('recover-other-branch','agency-auth-test','OTH','Konut','GENERAL')`),
    f.db.prepare(`INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name)
      VALUES('recover-other-pr','agency-auth-test','browse-i','recover-other-branch','OTH','Konut')`),
    ...fixtures.map(([id, customer, insurer, product, branch, start, end, status]) =>
      f.db.prepare(policy).bind(id, customer, insurer, product, branch, id, id, start, end, status),
    ),
    f.db.prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,
      closed_by_membership_id,loss_reason_id)
      SELECT id,agency_id,id,'LOST','2025-09-04T10:00:00.000Z','membership-browse-owner','analysis-loss'
      FROM policies WHERE id LIKE 'recover-old-%'`),
  ]);
  const cancellationPath = '/api/policies/recover-new-cancel';
  const cancellation = await f.request(cancellationPath + '/cancellation-context', 'GET', owner);
  expect(cancellation.status).toBe(200);
  const { data: cancellationContext } = (await cancellation.json()) as {
    data: { policyVersion: number; targetSetFingerprint: string };
  };
  const cancelled = await f.request(
    cancellationPath + '/cancel',
    'POST',
    owner,
    {
      expectedPolicyVersion: cancellationContext.policyVersion,
      targetSetFingerprint: cancellationContext.targetSetFingerprint,
      cancellationDate: '2026-09-12',
      reasonCode: 'CUSTOMER_REQUEST',
      reasonNotes: null,
    },
    await f.csrf(owner),
    { 'idempotency-key': crypto.randomUUID() },
  );
  expect(cancelled.status, await cancelled.text()).toBe(200);
  for (const cookie of [owner, member]) {
    for (const period of ['due', 'closed']) {
      const query = `?period=${period}&from=2026-09-01&to=2026-09-30&branch=browse-b&insurer=browse-i`;
      expect(
        renewalAnalysisSummarySchema.parse(await analysisData(query, cookie)).recoveredCustomers,
      ).toBe(1);
      expect(
        recoveredCustomersSchema.parse(await analysisData(query + '&metric=recovered', cookie)),
      ).toEqual({
        items: [{ id: 'browse-c', name: 'Işık Örnek', startedOn: '2026-09-11' }],
        nextCursor: null,
      });
    }
  }
  const unfiltered = '?period=due&from=2026-09-01&to=2026-09-30';
  expect(
    renewalAnalysisSummarySchema.parse(await analysisData(unfiltered)).recoveredCustomers,
  ).toBe(1);
  expect(
    renewalAnalysisSummarySchema.parse(await analysisData(unfiltered, foreign)).recoveredCustomers,
  ).toBe(0);
  expect(
    renewalAnalysisSummarySchema.parse(await analysisData(unfiltered + '&insurer=recover-i'))
      .recoveredCustomers,
  ).toBe(0);
});
it('keeps count totals and stable drill-down pages aligned without sharing cursors across actors or filters', async () => {
  const fixtures = Array.from({ length: 23 }, (_, n) => {
    const id = `report-page-${String(n).padStart(2, '0')}`;
    return [
      f.db
        .prepare(
          `INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
        assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
        VALUES(?,'agency-auth-test','browse-c','browse-i','browse-pr','browse-b','browse-pay','membership-browse-owner',?,?,
        '2020-01-01','2020-12-31',12345,'TRY')`,
        )
        .bind(id, id, id),
      f.db
        .prepare(
          `INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id)
        VALUES(?,'agency-auth-test',?)`,
        )
        .bind(id, id),
    ];
  });
  await f.db.batch(fixtures.flat());
  const range = '?period=due&from=2020-12-31&to=2020-12-31';
  const summary = renewalAnalysisSummarySchema.parse(await analysisData(range));
  expect(summary.counts).toMatchObject({ total: 23, open: 23, overdue: 23 });
  const first = renewalAnalysisRecordsSchema.parse(await analysisData(range + '&metric=overdue'));
  expect(first.items).toHaveLength(20);
  expect(first.nextCursor).toBeTruthy();
  const cursor = '&cursor=' + encodeURIComponent(first.nextCursor!);
  const second = renewalAnalysisRecordsSchema.parse(
    await analysisData(range + '&metric=overdue' + cursor),
  );
  expect(second.items.map(({ id }) => id)).toEqual([
    'report-page-20',
    'report-page-21',
    'report-page-22',
  ]);
  expect(second.nextCursor).toBeNull();
  expect(
    (await f.request(analysisPath + range + '&metric=overdue' + cursor, 'GET', owner)).status,
  ).toBe(400);
  expect(
    (await f.request(analysisPath + range + '&metric=open' + cursor, 'GET', member)).status,
  ).toBe(400);
});
it('opens one verifiable follow-up from an unrecovered row and prevents a concurrent duplicate', async () => {
  const filters = { period: 'due', from: '2026-09-01', to: '2026-09-30', branch: 'browse-b' };
  const search = '?' + new URLSearchParams(filters);
  expect(
    renewalAnalysisSummarySchema.parse(await analysisData(search, owner)).unrecoveredCustomers,
  ).toBe(2);
  const pending = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', owner),
  );
  expect(pending.items.map(({ id, followup }) => [id, followup])).toEqual([
    ['recover-cancel', 'AVAILABLE'],
    ['recover-other', 'AVAILABLE'],
  ]);
  const readOnly = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', member),
  );
  expect(readOnly.items.every((row) => row.followup === 'UNAVAILABLE')).toBe(true);
  const path = analysisPath + '/followups';
  const dueAt = new Date(Date.now() + 86_400_000).toISOString();
  const body = { filters, customerId: 'recover-cancel', branchId: 'browse-b', dueAt };
  const csrf = await f.csrf(owner);
  const submit = (key: string, input = body) =>
    f.request(path, 'POST', owner, input, csrf, { 'idempotency-key': key });
  expect((await f.request(path, 'POST', owner, body)).status).toBe(403);
  expect((await submit('recovered-denied', { ...body, customerId: 'browse-c' })).status).toBe(409);
  const attempts = ['recovery-one', 'recovery-two'];
  const requests = await Promise.all(attempts.map((key) => submit(key)));
  const responses = await Promise.all(
    requests.map(async (item) => ({ status: item.status, body: await item.json() })),
  );
  expect(responses.map(({ status }) => status).sort(), JSON.stringify(responses)).toEqual([
    201, 409,
  ]);
  const successful = responses.findIndex(({ status }) => status === 201);
  expect((await submit(attempts[successful]!)).status).toBe(201);
  const planned = recoveryFollowupResultSchema.parse(
    (responses[successful]!.body as { data: unknown }).data,
  );
  expect((await f.request(path + '/' + planned.operationId, 'GET', owner)).status).toBe(200);
  const task = await f.db
    .prepare(
      `SELECT COUNT(*) AS count,MIN(due_at) AS dueAt
    FROM tasks WHERE customer_id='recover-cancel' AND status='OPEN' AND title='Geri kazanım takibi'`,
    )
    .first();
  expect(task).toEqual({ count: 1, dueAt });
  const updated = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', owner),
  );
  expect(updated.items[0]).toMatchObject({
    id: 'recover-cancel',
    followup: 'OPEN',
    openTaskId: planned.taskId,
  });
  const shared = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', member),
  );
  expect(shared.items[0]).toMatchObject({
    id: 'recover-cancel',
    followup: 'OPEN',
    openTaskId: planned.taskId,
  });
  expect(
    (await f.request(`/api/tasks/${planned.taskId}/general-context`, 'GET', foreign)).status,
  ).toBe(404);
  const completed = await f.request(
    `/api/tasks/${planned.taskId}/complete`,
    'POST',
    owner,
    {
      expectedTaskVersion: 1,
      reasonCode: 'COMPLETED',
      notes: null,
    },
    csrf,
    { 'idempotency-key': 'complete-recovery-test' },
  );
  expect(completed.status, await completed.text()).toBe(200);
  const after = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', owner),
  );
  expect(after.items[0]).toMatchObject({ id: 'recover-cancel', followup: 'COMPLETED' });
  expect((await submit(attempts[successful]!)).status).toBe(201);
  const next = await submit('replan-before-cancel');
  expect(next.status).toBe(201);
  const replacement = recoveryFollowupResultSchema.parse(
    ((await next.json()) as { data: unknown }).data,
  );
  const cancelledPath = `/api/tasks/${replacement.taskId}/cancel`;
  const cancel = (key: string, cookie = owner, csrfToken = csrf) =>
    f.request(
      cancelledPath,
      'POST',
      cookie,
      {
        expectedTaskVersion: 1,
        reasonCode: 'NO_LONGER_NEEDED',
        notes: null,
      },
      csrfToken,
      { 'idempotency-key': key },
    );
  expect((await cancel('restricted-cancel', member, await f.csrf(member))).status).toBe(403);
  const cancelled = await cancel('cancel-recovery-test');
  expect(cancelled.status, await cancelled.clone().text()).toBe(200);
  const { data: cancelResult } = (await cancelled.json()) as {
    data: { operationId: string; status: string; taskId: string };
  };
  expect(cancelResult).toMatchObject({ status: 'CANCELLED', taskId: replacement.taskId });
  const cancelledContext = await f.request(
    `/api/tasks/${replacement.taskId}/general-context`,
    'GET',
    owner,
  );
  expect((await cancelledContext.json()) as unknown).toMatchObject({
    data: { status: 'CANCELLED', canCancel: false, canComplete: false },
  });
  expect(
    (
      await f.request(
        `/api/tasks/${replacement.taskId}/operations/${cancelResult.operationId}`,
        'GET',
        owner,
      )
    ).status,
  ).toBe(200);
  expect((await cancel('cancel-recovery-test')).status).toBe(200);
  expect((await cancel('new-key-for-cancelled-recovery')).status).toBe(409);
  const afterCancel = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', owner),
  );
  expect(afterCancel.items[0]).toMatchObject({
    id: 'recover-cancel',
    followup: 'CANCELLED',
    canPlan: 1,
    restoreTaskId: replacement.taskId,
    restoreTaskVersion: 2,
    restoreDueAt: dueAt,
  });
  const firstContext = await f.request(
    `/api/tasks/${planned.taskId}/general-context`,
    'GET',
    owner,
  );
  expect((await firstContext.json()) as unknown).toMatchObject({
    data: { status: 'COMPLETED', taskId: planned.taskId, taskVersion: 2 },
  });
  const restoreInput = {
    filters,
    customerId: body.customerId,
    taskId: replacement.taskId,
    expectedTaskVersion: 2,
  };
  const restore = (key: string, expectedTaskVersion = 2) =>
    f.request(path + '/restore', 'POST', owner, { ...restoreInput, expectedTaskVersion }, csrf, {
      'idempotency-key': key,
    });
  expect((await f.request(path + '/restore', 'POST', owner, restoreInput)).status).toBe(403);
  expect(
    (
      await f.request(path + '/restore', 'POST', member, restoreInput, await f.csrf(member), {
        'idempotency-key': 'read-only-restore',
      })
    ).status,
  ).toBe(403);
  const restores = await Promise.all([restore('undo-cancel'), restore('duplicate-undo')]);
  expect(restores.map((response) => response.status).sort()).toEqual([200, 409]);
  const restoredIndex = restores.findIndex((response) => response.status === 200);
  const restoredKey = ['undo-cancel', 'duplicate-undo'][restoredIndex]!;
  const { data: restored } = (await restores[restoredIndex]!.json()) as {
    data: { operationId: string };
  };
  expect(restored).toMatchObject({
    taskId: replacement.taskId,
    status: 'OPEN',
    taskVersion: 3,
    dueAt,
  });
  const retry = await restore(restoredKey);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ data: restored, replayed: true });
  const restoredProof = await f.request(
    `/api/tasks/${replacement.taskId}/operations/${restored.operationId}`,
    'GET',
    owner,
  );
  expect(await restoredProof.json()).toMatchObject({ data: restored });
  expect((await cancel('cancel-recovery-test')).status).toBe(200);
  const rows = await f.db
    .prepare(
      `SELECT id,status,due_at AS dueAt,version FROM tasks
     WHERE customer_id='recover-cancel' AND title='Geri kazanım takibi' ORDER BY version`,
    )
    .all();
  expect(rows.results).toEqual([
    { id: planned.taskId, status: 'COMPLETED', dueAt, version: 2 },
    { id: replacement.taskId, status: 'OPEN', dueAt, version: 3 },
  ]);
  expect(
    (
      await f.request(
        cancelledPath,
        'POST',
        owner,
        {
          expectedTaskVersion: 3,
          reasonCode: 'NO_LONGER_NEEDED',
          notes: null,
        },
        csrf,
        { 'idempotency-key': 'cancel-after-undo' },
      )
    ).status,
  ).toBe(200);
  const plannedAgain = await submit('replan-after-cancel');
  expect(plannedAgain.status).toBe(201);
  const sharedTask = recoveryFollowupResultSchema.parse(
    ((await plannedAgain.json()) as { data: unknown }).data,
  );
  expect((await restore('replacement-exists', 4)).status).toBe(409);
  const completeAsEmployee = (cookie: string, token: string, key: string) =>
    f.request(
      `/api/tasks/${sharedTask.taskId}/complete`,
      'POST',
      cookie,
      {
        expectedTaskVersion: 1,
        notes: null,
        reasonCode: 'COMPLETED',
      },
      token,
      { 'idempotency-key': key },
    );
  expect(
    (await completeAsEmployee(member, await f.csrf(member), 'read-only-complete')).status,
  ).toBe(403);
  await f.db
    .prepare(
      `DELETE FROM membership_permissions
    WHERE membership_id='membership-browse-member' AND permission_code='task.read'`,
    )
    .run();
  const withoutTaskRead = (await f.session('browse-member')).cookie;
  const unavailableTask = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', withoutTaskRead),
  );
  expect(unavailableTask.items[0]).toMatchObject({ followup: 'OPEN', openTaskId: null });
  await f.db
    .prepare(
      `INSERT INTO membership_permissions(id,membership_id,permission_code,scope)
    VALUES('browse-restore-task-read','membership-browse-member','task.read','ASSIGNED')`,
    )
    .run();
  await f.db
    .prepare(
      `INSERT INTO membership_permissions(id,membership_id,permission_code,scope)
    VALUES('browse-update-task','membership-browse-member','task.update','ASSIGNED')`,
    )
    .run();
  const qualified = (await f.session('browse-member')).cookie;
  expect(
    (await completeAsEmployee(qualified, await f.csrf(qualified), 'complete-assigned-to-owner'))
      .status,
  ).toBe(200);
  const closed = await f.db
    .prepare(
      `SELECT status,assignee_membership_id,completed_by_membership_id
    FROM tasks WHERE id=?`,
    )
    .bind(sharedTask.taskId)
    .first();
  expect(closed).toEqual({
    status: 'COMPLETED',
    assignee_membership_id: 'membership-browse-owner',
    completed_by_membership_id: 'membership-browse-member',
  });
  const afterSharedCompletion = unrecoveredCustomersSchema.parse(
    await analysisData(search + '&metric=unrecovered', qualified),
  );
  expect(afterSharedCompletion.items[0]).toMatchObject({
    id: 'recover-cancel',
    openTaskId: null,
    followup: 'COMPLETED',
  });
});
it('rechecks ASSIGNED scopes in SQL instead of treating a shared policy or task hint as authority', async () => {
  await f.db
    .prepare(
      "UPDATE membership_permissions SET scope='ASSIGNED' WHERE membership_id='membership-browse-member' AND permission_code='customer.read'",
    )
    .run();
  member = (await f.session('browse-member')).cookie;
  expect((await list('?view=ALL')).items).toEqual([]);
  expect((await f.request('/api/renewals/browse-r0', 'GET', member)).status).toBe(404);
  const scoped = renewalAnalysisSummarySchema.parse(await analysisData(reportRange));
  expect(scoped.counts.total).toBe(0);
  expect(scoped.previous?.branches).toEqual([]);
});

it('explains a lost renewal with its reason, note and closer', async () => {
  const r = await f.request('/api/renewals/browse-r1', 'GET', owner);
  expect(r.status).toBe(200);
  const data = ((await r.json()) as { data: RenewalBrowseDetail }).data;
  expect(data.state).toBe('LOST');
  expect(data.closure).toMatchObject({
    reason: 'Başka şirkette poliçe',
    note: 'PRIVATE-ANALYSIS-NOTE',
  });
  expect(data.closure?.closedByName).toEqual(expect.any(String));
  const open = await f.request('/api/renewals/browse-r3', 'GET', owner);
  if (open.status === 200)
    expect(((await open.json()) as { data: RenewalBrowseDetail }).data.closure).toBeUndefined();
});
