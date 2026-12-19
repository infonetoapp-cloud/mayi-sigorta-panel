// @vitest-environment node
// Y3 — İndeksli müşteri ve yenileme araması. Sentetik veri.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  customerIndexTerms,
  customerSearchTokens,
  foldSearchText,
} from '../src/server/customers/search-terms';
import { customerCoverageFixture } from './support/customer-coverage-fixture';
import type { CustomerListResponseData } from '../src/shared/types';
import type { RenewalBrowsePage } from '../src/shared/renewal-browsing';

function migrated() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync('db/migrations')
    .filter((n) => /^\d{4}_.*\.sql$/u.test(n))
    .sort())
    db.exec(readFileSync(`db/migrations/${name}`, 'utf8'));
  const at = "'2026-01-01T00:00:00.000Z'";
  db.exec(`
    INSERT INTO agencies(id,status) VALUES('a','PROVISIONING');
    INSERT INTO users(id,status) VALUES('u','INACTIVE');
    INSERT INTO agency_memberships(id,agency_id,user_id,type,status,invitation_email,invitation_expires_at)
      VALUES('m','a','u','OWNER','INVITED','owner@example.invalid','2099-01-01T00:00:00.000Z');
    INSERT INTO auth_identities(id,user_id,issuer,subject,verified_email,status)
      VALUES('i','u','https://issuer.example.invalid','s','owner@example.invalid','ACTIVE');
    UPDATE users SET status='ACTIVE',version=version+1 WHERE id='u';
    UPDATE agency_memberships SET status='ACTIVE',activated_at=${at},version=version+1,permission_version=permission_version+1 WHERE id='m';
    UPDATE agencies SET status='ACTIVE',bootstrap_completed_at=${at},activated_at=${at},version=version+1 WHERE id='a';`);
  return db;
}

const SAMPLES: Array<[string, string | null, string | null]> = [
  ['İpek Şahin', null, null],
  ['IŞIK ÖRNEK', 'Isik.Ornek@Example.invalid', '+90 555 000 00 01'],
  ['Deneme Ticaret A.Ş.', 'muhasebe@example.invalid', '0 (212) 555-1234'],
  ['  Çağrı   Güneş-Ünal ', null, '5551112233'],
  ["O'Brien / Smith & Co; Ltd: +1", ' Kurumsal@Example.invalid ', '0555 111 22 33'],
  ['Ğ ğ Ü ü Ö ö Ç ç İ ı I i', null, '12'],
  ['Élodie Ñandú', null, 'abc123'],
  ['Tek', null, '+44 20 7946 0958'],
  ['x'.repeat(80) + ' kısa', 'u'.repeat(70) + '@example.invalid', '905551234567'],
  ['Tab\tAyraç\nSatır\rSonu "Tırnak" \\ Ters', null, null],
];

describe('belirteç kuralları', () => {
  it('SQL tetikleyicisi ile TypeScript karşılığı birebir aynı belirteçleri üretir', () => {
    const db = migrated();
    const insert = db.prepare(
      "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id,email,phone) VALUES(?,'a','INDIVIDUAL',?,'S','M','m',?,?)",
    );
    const terms = db.prepare(
      'SELECT term FROM customer_search_terms WHERE agency_id=? AND customer_id=? ORDER BY term',
    );
    SAMPLES.forEach(([name, email, phone], i) => {
      insert.run(`c${i}`, name, email, phone);
      const sql = (terms.all('a', `c${i}`) as Array<{ term: string }>).map((r) => r.term);
      expect(sql, name).toEqual(
        customerIndexTerms({ display_name: name, email, phone }).sort((a, b) =>
          Buffer.compare(Buffer.from(a), Buffer.from(b)),
        ),
      );
    });
    expect(
      customerIndexTerms({ display_name: 'IŞIK ÖRNEK', email: null, phone: '+90 555 000 00 01' }),
    ).toEqual(['05550000001', '5550000001', '905550000001', 'isik', 'ornek']);
  });

  it('ad, e-posta ve telefon değişince eski belirteçler silinir, yenileri eklenir; diğer güncellemeler dokunmaz', () => {
    const db = migrated();
    db.exec(
      "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id,email,phone) VALUES('c','a','INDIVIDUAL','Eski Ad','S','M','m','eski@example.invalid','05551112233')",
    );
    const terms = () =>
      (
        db
          .prepare('SELECT term FROM customer_search_terms WHERE customer_id=? ORDER BY term')
          .all('c') as Array<{ term: string }>
      ).map((r) => r.term);
    const suffixes = () =>
      db
        .prepare('SELECT suffix FROM customer_search_suffixes WHERE customer_id=?')
        .all('c')
        .map((row) => row.suffix);
    expect(suffixes()).toEqual(expect.arrayContaining(['ski', 'ki']));
    expect(terms()).toContain('eski');
    db.exec(
      "UPDATE customers SET display_name='Yeni Ünvan',email=NULL,phone='+90 532 000 00 00',version=version+1 WHERE id='c'",
    );
    expect(suffixes()).not.toContain('ski');
    expect(suffixes()).toContain('nvan');
    expect(terms()).toEqual(
      customerIndexTerms({
        display_name: 'Yeni Ünvan',
        email: null,
        phone: '+90 532 000 00 00',
      }).sort(),
    );
    const before = terms();
    db.exec("UPDATE customers SET first_name='Değişmez',version=version+1 WHERE id='c'");
    expect(terms()).toEqual(before);
    // Belirteç tablosunda başka müşteriye ait satır kalmaz.
    expect(
      (db.prepare('SELECT count(*) n FROM customer_search_terms').get() as { n: number }).n,
    ).toBe(before.length);
  });

  it('arama metnini kelime, telefon ve e-posta önekine çevirir; 2 karakterden kısa aramayı reddeder', () => {
    expect(customerSearchTokens('ahmet YIL')).toEqual(['ahmet', 'yil']);
    expect(customerSearchTokens('İpek Şahin')).toEqual(['sahin', 'ipek']);
    expect(customerSearchTokens('0555 000 11')).toEqual(['055500011']);
    expect(customerSearchTokens('+90 (555) 1')).toEqual(['905551']);
    expect(customerSearchTokens('Isik.Ornek@Exam')).toEqual(['isik.ornek@exam']);
    expect(customerSearchTokens('a. ş. deneme')).toEqual(['deneme']);
    expect(customerSearchTokens('page-')).toEqual(['page']);
    expect(() => customerSearchTokens('a')).toThrow('CUSTOMER_SEARCH_TOO_SHORT');
    expect(() => customerSearchTokens('a ş')).toThrow('CUSTOMER_SEARCH_TOO_SHORT');
    expect(customerSearchTokens('bir iki üç dört beş altı')).toHaveLength(4);
    expect(foldSearchText('IŞIK ığdır İZMİR')).toBe('isik igdir izmir');
  });
});

describe('15.000 sentetik müşteride okuma maliyeti', () => {
  const COUNT = 15_000;
  let f: Awaited<ReturnType<typeof customerCoverageFixture>>;
  beforeAll(async () => {
    f = await customerCoverageFixture();
    await f.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${COUNT})
        INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id,email,phone)
        SELECT 'bulk-'||i,'agency-auth-test','INDIVIDUAL','Ad'||(i%300)||' Soyad'||i,'Sentetik','Müşteri',
          'membership-coverage-owner','kisi'||i||'@example.invalid','0532'||printf('%07d',i) FROM n`,
      )
      .run();
    await f.customer('rare', 'coverage-owner', 'Nadir Benzersizoğlu');
    await f.db
      .prepare(
        "UPDATE customers SET phone='+90 555 000 11 22',email='nadir.kisi@example.invalid',version=version+1 WHERE id='rare'",
      )
      .run();
    await f.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${COUNT})
        INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
        SELECT 'bp-'||i,'agency-auth-test','bulk-'||i,'coverage-i','coverage-product-kasko','coverage-kasko','coverage-pay','membership-coverage-owner',
          'SYN-'||printf('%06d',i),'SYN'||printf('%06d',i),'2026-01-01','2027-01-01',10000,'TRY' FROM n`,
      )
      .run();
    await f.db
      .prepare(
        `INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
        VALUES('rare-p','agency-auth-test','rare','coverage-i','coverage-product-kasko','coverage-kasko','coverage-pay','membership-coverage-owner','NDR-77','NDR77','2026-01-01','2027-01-01',10000,'TRY')`,
      )
      .run();
    await f.db
      .prepare(
        `INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id)
        SELECT 'br-'||substr(id,4),agency_id,id,'membership-coverage-owner' FROM policies WHERE id LIKE 'bp-%' OR id='rare-p'`,
      )
      .run();
  }, 300_000);
  afterAll(async () => {
    await f?.mf.dispose();
  });

  /** İsteği çalıştırır; adı verilen tablodan okuyan sorguların rows_read değerlerini toplar. */
  async function measured(path: string, marker: string) {
    const db = f.db;
    const reads: number[] = [];
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const wrap = (statement: D1PreparedStatement, sql: string, values: unknown[] = []) =>
      new Proxy(statement, {
        get(target, key) {
          if (key === 'bind') return (...next: unknown[]) => wrap(target.bind(...next), sql, next);
          if (key === 'all')
            return async () => {
              const result = await target.all();
              if (sql.includes(marker)) {
                reads.push(result.meta.rows_read);
                statements.push({ sql, values });
              }
              return result;
            };
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    f.env.DB = new Proxy(db, {
      get(target, key) {
        if (key === 'prepare') return (sql: string) => wrap(db.prepare(sql), sql);
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    try {
      const response = await f.request(path, 'GET', f.owner);
      return { response, reads, statements };
    } finally {
      f.env.DB = db;
    }
  }

  it('müşteri araması indeksi kullanır; nadir eşleşmede okuma ≤ 200, eski tam taramayla karşılaştırma', async () => {
    const cases: Array<[string, string[] | null]> = [
      ['benzersiz', ['rare']],
      ['zersiz', ['rare']],
      ['dir zersiz', ['rare']],
      ['NADİR benz', ['rare']],
      ['nadir.kisi@ex', ['rare']],
      ['0555 000 11', ['rare']],
      ['555 000 11 22', ['rare']],
      ['yokboyle', []],
      ['soyad14999', ['bulk-14999']],
    ];
    const report: Record<string, number> = {};
    for (const [search, expected] of cases) {
      const { response, reads, statements } = await measured(
        '/api/customers?limit=20&search=' + encodeURIComponent(search),
        'customer_search_terms',
      );
      expect(response.status, search).toBe(200);
      const { data } = (await response.json()) as { data: CustomerListResponseData };
      if (expected)
        expect(
          data.items.map((c) => c.id),
          search,
        ).toEqual(expected);
      expect(reads, search).toHaveLength(1);
      expect(reads[0]!, search).toBeLessThanOrEqual(200);
      report[search] = reads[0]!;
      const plan = (
        await f.db
          .prepare('EXPLAIN QUERY PLAN ' + statements[0]!.sql)
          .bind(...statements[0]!.values)
          .all<{ detail: string }>()
      ).results.map((r) => r.detail);
      expect(plan.join('\n'), search).toMatch(/SEARCH customer_search_terms USING PRIMARY KEY/u);
      expect(plan.join('\n'), search).not.toMatch(/SCAN customers/u);
    }
    // Yaygın önek: okuma eşleşme sayısıyla orantılı, acentenin tamamıyla değil.
    const common = await measured('/api/customers?limit=20&search=ad17', 'customer_search_terms');
    const commonMatches = (await f.db
      .prepare(
        "SELECT count(*) n FROM customers WHERE agency_id='agency-auth-test' AND instr(lower(display_name),'ad17')>0",
      )
      .first<{ n: number }>())!.n;
    expect(common.response.status).toBe(200);
    expect(common.reads[0]!).toBeLessThanOrEqual(commonMatches * 3 + 50);
    // Eski koşul (Türkçe katlanmış ad üzerinde instr) bütün acente satırlarını tarıyordu.
    const legacy = await f.db
      .prepare(
        `SELECT * FROM customers WHERE agency_id=? AND (instr(lower(display_name),?)>0 OR instr(lower(email),?)>0 OR instr(lower(phone),?)>0) ORDER BY created_at DESC LIMIT 21`,
      )
      .bind('agency-auth-test', 'yokboyle', 'yokboyle', 'yokboyle')
      .all();
    expect(legacy.meta.rows_read).toBeGreaterThan(COUNT);
    console.info(
      JSON.stringify({
        customerSearchRowsRead: report,
        commonPrefix: { matches: commonMatches, rowsRead: common.reads[0] },
        legacyNoMatchRowsRead: legacy.meta.rows_read,
      }),
    );
    expect((await f.request('/api/customers?search=a', 'GET', f.owner)).status).toBe(400);
  }, 120_000);

  it('şirket kayıtlarını ararken yalnız erişilebilen poliçeleri ve müşteri adlarını bulur', async () => {
    const read = async (path: string, cookie: string) => {
      const res = await f.request(path, 'GET', cookie);
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { items: { id: string }[] } }).data.items.map(
        (item) => item.id,
      );
    };
    const policy = '/api/policies?includeLabels=true&searchMode=any&search=';
    expect(await read(policy + 'zersiz', f.owner)).toEqual(['rare-p']);
    expect(await read(policy + '05550001122', f.member)).toEqual(['rare-p']);
    expect(await read('/api/customers?search=NDR-7', f.member)).toEqual(['rare']);
    await f.customer('hidden', 'coverage-owner', 'Eda Hürışık');
    await f.policy('HIDDEN883', 'hidden', 'health');
    expect(await read('/api/customers?search=HIDDEN883', f.member)).toEqual([]);
    expect(await read(policy + 'urisik', f.member)).toEqual([]);
    expect(await read('/api/customers?search=HIDDEN883', f.owner)).toEqual([]);
    await f.db
      .prepare(
        "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES('coverage-health-grant','membership-coverage-a','sensitive.health.read','UNSCOPED')",
      )
      .run();
    expect(await read('/api/customers?search=HIDDEN883', f.member)).toEqual(['hidden']);
    expect(await read(policy + 'urisik', f.member)).toEqual(['HIDDEN883']);
  });
  it('tek müşteri poliçe özetini getirirken portföyü taramaz', async () => {
    const db = f.db;
    const reads: number[] = [];
    f.env.DB = new Proxy(db, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const result = await db.batch(statements);
            for (const entry of result) reads.push(entry.meta.rows_read);
            return result;
          };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    try {
      const response = await f.request(
        '/api/customers?limit=20&include=coverage&search=benzersiz',
        'GET',
        f.member,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: CustomerListResponseData };
      expect(body.data.items.map((x) => x.id)).toEqual(['rare']);
      expect(body.data.items[0]?.coverage?.available).toBe(true);
      expect(reads.length).toBeGreaterThanOrEqual(2);
      console.info(JSON.stringify({ coverageBatchReads: reads }));
      expect(Math.max(...reads), JSON.stringify(reads)).toBeLessThan(200);
    } finally {
      f.env.DB = db;
    }
  });
  it('yenileme araması ad, telefon ve poliçe no önekiyle indeksten aday seçer; nadir eşleşmede okuma ≤ 200', async () => {
    const report: Record<string, number> = {};
    for (const [q, expected] of [
      ['Benzersizoğlu', null],
      ['zersiz', null],
      ['NDR-7', null],
      ['SYN-01234', null],
      ['yokboyle', []],
    ] as const) {
      const { response, reads, statements } = await measured(
        '/api/renewals?view=ALL&limit=20&q=' + encodeURIComponent(q),
        'expiring_policy_id IN',
      );
      expect(response.status, q).toBe(200);
      const { data } = (await response.json()) as { data: RenewalBrowsePage };
      if (expected && expected.length === 0) expect(data.items, q).toEqual([]);
      if (q === 'zersiz' || q === 'Benzersizoğlu' || q === 'NDR-7')
        expect(
          data.items.map((r) => r.policy.number),
          q,
        ).toEqual(['NDR-77']);
      if (q === 'SYN-01234')
        expect(
          data.items.map((r) => r.policy.number),
          q,
        ).toEqual(Array.from({ length: 10 }, (_, i) => `SYN-01234${i}`));
      expect(reads, q).toHaveLength(1);
      report[q] = reads[0]!;
      const plan = (
        await f.db
          .prepare('EXPLAIN QUERY PLAN ' + statements[0]!.sql)
          .bind(...statements[0]!.values)
          .all<{ detail: string }>()
      ).results
        .map((r) => r.detail)
        .join('\n');
      expect(reads[0]!, `${q}\n${plan}`).toBeLessThanOrEqual(200);
      expect(plan, q).not.toMatch(/SCAN r\b|SCAN p\b|SCAN c\b/u);
    }
    console.info(JSON.stringify({ renewalSearchRowsRead: report }));
    expect((await f.request('/api/renewals?q=a', 'GET', f.owner)).status).toBe(400);
  }, 120_000);
});
