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
    ).toBe(16);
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
  } finally {
    await f.mf.dispose();
  }
}, 180000);
