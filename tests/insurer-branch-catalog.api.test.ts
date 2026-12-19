// @vitest-environment node
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { localAuthFixture } from './support/local-auth-fixture';

it('extends the Turkish catalog exactly once and registers health and motor policies without an insurer customer number', async () => {
  const f = await localAuthFixture();
  try {
    await f.seed('catalog-owner', 'OWNER');
    await f.seed('catalog-other', 'OWNER', false, 'other');
    const agency = 'agency-auth-test';
    const sql = (q: string) => f.db.prepare(q);
    const runMigration = () =>
      f.db.batch(
        readFileSync('db/migrations/0049_insurer_branch_catalog.sql', 'utf8')
          .split('--> statement-breakpoint')
          .map((q) => sql(q.trim())),
      );
    const count = async (q: string) =>
      (await sql('SELECT COUNT(*) AS n FROM ' + q).first<{ n: number }>())!.n;
    const insurers = [
      ['ANADOLU', 'Anadolu Sigorta'],
      ['MARPFRE', 'MAPFRE Sigorta'],
      ['ANADOLU_HAYAT', 'Anadolu Hayat Emeklilik'],
      ['ALLIANZ', 'Allianz Sigorta'],
      ['HDI', 'HDI Sigorta'],
      ['SOMPO', 'Sompo Sigorta'],
    ];
    await f.db.batch([
      ...insurers.map(([code, name]) =>
        sql('INSERT INTO insurers(id,agency_id,code,name) VALUES(?,?,?,?)').bind(
          code,
          agency,
          code,
          name,
        ),
      ),
      sql(
        "INSERT INTO insurers(id,agency_id,code,name) VALUES('other-i','other','HDI','HDI Sigorta')",
      ),
      sql("INSERT INTO payment_methods(id,agency_id,code,name) VALUES('pay',?,'PAY','Test')").bind(
        agency,
      ),
      ...Array.from({ length: 18 }, (_, i) =>
        sql(
          'INSERT INTO insurance_branches(id,agency_id,code,name,data_classification,supports_vehicle_details) VALUES(?,?,?,?,?,?)',
        ).bind(
          'b' + i,
          agency,
          'B' + i,
          ['Sağlık', 'Kasko'][i] ?? 'Branş ' + i,
          i === 0 ? 'HEALTH' : 'GENERAL',
          i === 1 ? 1 : 0,
        ),
      ),
      ...Array.from({ length: 18 }, (_, i) =>
        sql(
          'INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES(?,?,?,?,?,?)',
        ).bind(
          'p' + i,
          agency,
          i < 16 ? 'ANADOLU' : 'ANADOLU_HAYAT',
          'b' + i,
          'P' + i,
          'Özel ürün ' + i,
        ),
      ),
    ]);
    await sql(`INSERT INTO agency_settings(id, agency_id, default_insurer_id)
      VALUES('settings',?,'ANADOLU') ON CONFLICT (agency_id) DO UPDATE SET
      default_insurer_id = excluded.default_insurer_id, version = agency_settings.version+1`)
      .bind(agency)
      .run();
    await runMigration();
    const rows = async () =>
      (
        await sql(
          'SELECT i.id,i.name,p.id AS product,p.name AS productName,p.branch_id FROM insurers i JOIN insurance_products p ON p.insurer_id=i.id ORDER BY p.id',
        ).all()
      ).results;
    const first = await rows();
    expect(first).toHaveLength(61 * 16 + 2);
    expect(await count("insurers WHERE agency_id='other'")).toBe(1);
    expect(await count("insurers WHERE agency_id='agency-auth-test'")).toBe(61);
    expect(
      await count("insurers WHERE code IN ('MAGDEBURGER','AREX','GRI','MELLCE','PRIVE')"),
    ).toBe(0);
    expect(
      await count(
        "insurers WHERE code IN ('AXA','TURKIYE','ZURICH','AKSIGORTA','VEHA','QUICK','DOGA')",
      ),
    ).toBe(7);
    expect(await count("insurance_products WHERE insurer_id='MARPFRE'")).toBe(16);
    expect(first).toContainEqual(
      expect.objectContaining({ product: 'p16', productName: 'Özel ürün 16' }),
    );
    await runMigration();
    expect(await rows()).toEqual(first);
    const cookie = (await f.session('catalog-owner')).cookie;
    const catalogResponse = await f.request('/api/catalogs/selectable', 'GET', cookie);
    expect(catalogResponse.status).toBe(200);
    const { data } = (await catalogResponse.json()) as {
      data: {
        insurers: { id: string; name: string }[];
        defaultInsurerId: string;
        products: { branchId: string; insurerId: string }[];
      };
    };
    expect(data.defaultInsurerId).toBe('ANADOLU');
    expect(data.insurers[0]?.id).toBe('ANADOLU');
    expect(data.insurers).toHaveLength(61);
    const names = data.insurers.slice(1).map((i) => i.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'tr')));
    for (const insurer of data.insurers) {
      const branches = data.products
        .filter((p) => p.insurerId === insurer.id)
        .map((p) => p.branchId);
      expect(branches).toEqual(
        expect.arrayContaining(Array.from({ length: 16 }, (_, i) => 'b' + i)),
      );
    }
    const create = async (path: string, body: unknown) => {
      const r = await f.request('/api/' + path, 'POST', cookie, body, await f.csrf(cookie), {
        'idempotency-key': crypto.randomUUID(),
      });
      expect(r.status, await r.clone().text()).toBe(201);
      return ((await r.json()) as { data: { id: string } }).data.id;
    };
    const newId = await create('catalogs/insurers', { code: 'SYNTH', name: 'Yeni Şirket' });
    expect(
      await count(
        "insurance_products WHERE insurer_id=(SELECT id FROM insurers WHERE code='SYNTH')",
      ),
    ).toBe(18);
    expect(newId).toBeTruthy();
    const customerId = await create('customers', {
      type: 'INDIVIDUAL',
      firstName: 'Örnek',
      lastName: 'Kişi',
    });
    const vehicleId = await create('customers/' + customerId + '/vehicles', {
      expectedVersion: 1,
      details: { plate: '34 ABC 124' },
      status: 'ACTIVE',
    });
    for (const permission of ['sensitive.health.read', 'sensitive.health.write'])
      await sql(
        "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES(?,'membership-catalog-owner',?,'UNSCOPED')",
      )
        .bind(crypto.randomUUID(), permission)
        .run();
    for (const branchId of ['b0', 'b1']) {
      const product = first.find((r) => r.id === 'MARPFRE' && r.branch_id === branchId)!;
      const policyId = await create('policies', {
        customerId,
        insurerId: 'MARPFRE',
        branchId,
        productId: product.product,
        paymentMethodId: 'pay',
        policyNumber: 'MAP-' + branchId,
        startDate: '2026-12-01',
        endDate: '2027-12-01',
        grossPremium: '123.45',
        currency: 'TRY',
        installmentCount: null,
      });
      if (branchId === 'b1') {
        const linked = await f.request(
          '/api/policies/' + policyId + '/vehicle',
          'PUT',
          cookie,
          { expectedVersion: 1, vehicleId, vehicleVersion: 1 },
          await f.csrf(cookie),
          { 'idempotency-key': crypto.randomUUID() },
        );
        expect(linked.status, await linked.clone().text()).toBe(200);
      }
    }
    expect(await count("policies WHERE insurer_id='MARPFRE'")).toBe(2);
    await sql(
      "UPDATE insurance_products SET status='INACTIVE' WHERE insurer_id='HDI' AND branch_id='b0'",
    ).run();
    await runMigration();
    expect(await count("insurance_products WHERE insurer_id='HDI' AND status='ACTIVE'")).toBe(15);
    // New and historic branches have to work even without an Anadolu product.
    await sql(
      "INSERT INTO insurers (id,agency_id,code,name,status) VALUES ('off',?,'OFF','Eski','INACTIVE')",
    )
      .bind(agency)
      .run();
    await sql(
      "INSERT INTO insurance_branches(id,agency_id,code,name,status) VALUES('off-b',?,'OFF','Kapalı','INACTIVE')",
    )
      .bind(agency)
      .run();
    const key = crypto.randomUUID();
    const addBranch = async () =>
      f.request(
        '/api/catalogs/branches',
        'POST',
        cookie,
        { code: 'HEKIM', name: 'Hekim Sorumluluk' },
        await f.csrf(cookie),
        { 'idempotency-key': key },
      );
    const branch = await addBranch();
    expect(branch.status, await branch.clone().text()).toBe(201);
    const branchId = ((await branch.json()) as { data: { id: string } }).data.id;
    expect((await addBranch()).status).toBe(201);
    const match = await sql('SELECT id,insurer_id FROM insurance_products WHERE branch_id=?')
      .bind(branchId)
      .all<{ id: string; insurer_id: string }>();
    expect(match.results).toHaveLength(62);
    expect(new Set(match.results.map((p) => p.insurer_id)).size).toBe(62);
    expect(new Set(match.results.map((p) => p.id)).size).toBe(62);
    expect(match.results.some((p) => ['off', 'other-i'].includes(p.insurer_id))).toBe(false);
    await create('policies', {
      customerId,
      insurerId: 'MARPFRE',
      branchId,
      productId: match.results.find((p) => p.insurer_id === 'MARPFRE')!.id,
      paymentMethodId: 'pay',
      policyNumber: 'NEW-HEKIM',
      startDate: '2026-12-01',
      endDate: '2027-12-01',
      grossPremium: '100',
      currency: 'TRY',
      installmentCount: null,
    });
    await sql(
      "INSERT INTO insurance_branches(id,agency_id,code,name) VALUES('legacy',?,'1','Eski branş')",
    )
      .bind(agency)
      .run();
    const fill = () => sql(readFileSync('db/migrations/0052_branch_coverage.sql', 'utf8')).run();
    const previous = await rows();
    await fill();
    const after = await rows();
    expect(after).toEqual(expect.arrayContaining(previous));
    expect(await count("insurance_products WHERE branch_id='legacy'")).toBe(62);
    expect(
      await count("insurance_products WHERE branch_id='off-b' OR insurer_id IN ('off','other-i')"),
    ).toBe(0);
    expect(
      await count(
        "insurance_products WHERE insurer_id='HDI' AND branch_id='b0' AND status='ACTIVE'",
      ),
    ).toBe(0);
    await fill();
    expect(await rows()).toEqual(after);
    await sql("INSERT INTO insurers(id,agency_id,code,name) VALUES('reopen',?,'REOPEN','Eski')")
      .bind(agency)
      .run();
    await sql(
      "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name,status) VALUES('closed-item',?,'reopen','b0','OLD01','Kapalı ürün','INACTIVE')",
    )
      .bind(agency)
      .run();
    await sql("UPDATE insurers SET status='INACTIVE',version=2 WHERE id='reopen'").run();
    const reopenKey = crypto.randomUUID();
    const reopen = async (idempotencyKey: string) =>
      f.request(
        '/api/catalogs/insurers/reopen',
        'PATCH',
        cookie,
        { expectedVersion: 2, name: 'Eski', reactivate: true },
        await f.csrf(cookie),
        { 'idempotency-key': idempotencyKey },
      );
    const activated = await reopen(reopenKey);
    expect(activated.status, await activated.clone().text()).toBe(200);
    expect((await reopen(reopenKey)).status).toBe(200);
    expect((await reopen(crypto.randomUUID())).status).toBe(409);
    expect(await count("insurers WHERE id='reopen' AND status='ACTIVE' AND version=3")).toBe(1);
    expect(await count("insurance_products WHERE insurer_id='reopen' AND status='ACTIVE'")).toBe(
      (await count("insurance_branches WHERE agency_id='agency-auth-test' AND status='ACTIVE'")) -
        1,
    );
    expect(
      await count(
        "insurance_products WHERE insurer_id='reopen' AND branch_id='b0' AND status='ACTIVE'",
      ),
    ).toBe(0);
    expect(await count("insurance_products WHERE insurer_id='reopen' AND branch_id='off-b'")).toBe(
      0,
    );
  } finally {
    await f.mf.dispose();
  }
}, 180000);
