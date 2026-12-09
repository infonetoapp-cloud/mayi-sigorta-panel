// @vitest-environment node
// B2 içe aktarma: tamamen sentetik veri; gerçek müşteri verisi yoktur.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { commitPlan, reconcile } from '../scripts/import/commit';
import { inline, literal, sqliteImportDb, type ImportDb } from '../scripts/import/db';
import { buildPlan, resolveContext, type ImportPlan } from '../scripts/import/plan';
import {
  mapRows,
  mappingSchema,
  parseCsv,
  parseDate,
  sha256Hex,
  type ImportMapping,
} from '../scripts/import/source';

const OWNER = 'owner@example.invalid';
const MEMBER = 'temsilci@example.invalid';

const mapping: ImportMapping = mappingSchema.parse({
  mappingVersion: 'test-1',
  sourceNamespace: 'eski-panel',
  columns: {
    customerType: 'Müşteri Tipi',
    customerName: ['Ad Soyad / Unvan', 'Müşteri'],
    customerExternalNo: 'Müşteri No',
    phone: 'Telefon',
    email: 'E-posta',
    insurer: 'Sigorta Şirketi',
    branch: 'Branş',
    product: 'Ürün',
    paymentMethod: 'Ödeme',
    policyNumber: 'Poliçe No',
    startDate: 'Başlangıç',
    endDate: 'Bitiş',
    grossPremium: 'Brüt Prim',
    currency: 'Döviz',
    assigneeEmail: 'Temsilci',
  },
  defaults: { assigneeEmail: OWNER },
});

const HEADER = [
  'Müşteri No',
  'Müşteri Tipi',
  'Ad Soyad / Unvan',
  'Telefon',
  'E-posta',
  'Sigorta Şirketi',
  'Branş',
  'Ürün',
  'Ödeme',
  'Poliçe No',
  'Başlangıç',
  'Bitiş',
  'Brüt Prim',
  'Döviz',
  'Temsilci',
];
type Row = Partial<Record<(typeof HEADER)[number], string>>;
const row = (r: Row): Row => ({
  'Müşteri Tipi': 'Bireysel',
  'Sigorta Şirketi': 'Örnek Sigorta',
  Branş: 'Kasko',
  Ödeme: 'Nakit',
  Başlangıç: '01.01.2026',
  Bitiş: '01.01.2027',
  'Brüt Prim': '1250,50',
  Döviz: 'TRY',
  ...r,
});
function csv(rows: Row[], header = HEADER, sep = ';'): string {
  const cell = (v = '') => (/[;"\n,]/u.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return (
    '﻿' +
    [header.join(sep), ...rows.map((r) => header.map((h) => cell(r[h])).join(sep))].join('\r\n') +
    '\r\n'
  );
}

const BASE: Row[] = [
  row({
    'Müşteri No': 'M-1',
    'Ad Soyad / Unvan': 'Örnek Kişi Bir',
    'Poliçe No': 'KSK-0001',
    Temsilci: MEMBER,
  }),
  row({
    'Müşteri No': 'M-1',
    'Ad Soyad / Unvan': 'Örnek Kişi Bir',
    Branş: 'Trafik',
    'Poliçe No': 'TRF-0001',
    'Brüt Prim': '800',
  }),
  row({
    'Müşteri No': 'M-2',
    'Müşteri Tipi': 'Kurumsal',
    'Ad Soyad / Unvan': 'Deneme Ticaret A.Ş.',
    'E-posta': 'muhasebe@example.invalid',
    'Poliçe No': 'KSK-0002',
    'Brüt Prim': '12.345,67',
  }),
  row({
    'Ad Soyad / Unvan': 'Telefonlu Kişi',
    Telefon: '0555 000 00 01',
    'Poliçe No': 'KSK-0003',
    Döviz: 'USD',
    'Brüt Prim': '100',
  }),
  row({ 'Ad Soyad / Unvan': 'Tek Adlı Kişi', 'Poliçe No': 'KSK-0004' }),
];

let open: DatabaseSync[] = [];
afterEach(() => {
  for (const d of open) d.close();
  open = [];
});

function seed(): { raw: DatabaseSync; db: ImportDb } {
  const raw = new DatabaseSync(':memory:');
  open.push(raw);
  raw.exec('PRAGMA foreign_keys=ON');
  for (const n of readdirSync('db/migrations')
    .filter((n) => /^\d{4}_.*\.sql$/u.test(n))
    .sort())
    raw.exec(readFileSync(`db/migrations/${n}`, 'utf8'));
  const at = "'2026-01-01T00:00:00.000Z'";
  const exp = "'2099-01-01T00:00:00.000Z'";
  // Acente açılışı: davetli sahip → doğrulanmış kimlik → aktif üyelik → aktif acente.
  for (const [agency, user, membership, email] of [
    ['a', 'u-owner', 'm-owner', OWNER],
    ['b', 'u-other', 'm-other', 'yabanci@example.invalid'],
  ] as const)
    raw.exec(`
      INSERT INTO agencies(id,status) VALUES('${agency}','PROVISIONING');
      INSERT INTO users(id,status) VALUES('${user}','INACTIVE');
      INSERT INTO agency_memberships(id,agency_id,user_id,type,status,invitation_email,invitation_expires_at)
        VALUES('${membership}','${agency}','${user}','OWNER','INVITED','${email}',${exp});
      INSERT INTO auth_identities(id,user_id,issuer,subject,verified_email,status)
        VALUES('id-${user}','${user}','https://issuer.example.invalid','sub-${user}','${email}','ACTIVE');
      UPDATE users SET status='ACTIVE',version=version+1 WHERE id='${user}';
      UPDATE agency_memberships SET status='ACTIVE',activated_at=${at},version=version+1,permission_version=permission_version+1 WHERE id='${membership}';
      UPDATE agencies SET status='ACTIVE',bootstrap_completed_at=${at},activated_at=${at},version=version+1 WHERE id='${agency}';
    `);
  raw.exec(`
    INSERT INTO users(id,status) VALUES('u-member','ACTIVE'),('u-gone','ACTIVE');
    INSERT INTO agency_memberships(id,agency_id,user_id,type,status,invitation_email,invitation_expires_at,activated_at) VALUES
      ('m-member','a','u-member','MEMBER','ACTIVE','${MEMBER}',${exp},${at});
    INSERT INTO agency_memberships(id,agency_id,user_id,type,status,invitation_email,invitation_expires_at,inactivated_at) VALUES
      ('m-gone','a','u-gone','MEMBER','INACTIVE','ayrilan@example.invalid',${exp},${at});
    INSERT INTO insurers(id,agency_id,code,name) VALUES('i-orn','a','ORN','Örnek Sigorta'),('i-den','a','DEN','Deneme Sigorta'),('i-b','b','ORN','Örnek Sigorta');
    INSERT INTO insurance_branches(id,agency_id,code,name) VALUES('b-ksk','a','KASKO','Kasko'),('b-trf','a','TRAFIK','Trafik');
    INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('b-sg','a','SAGLIK','Sağlık','HEALTH');
    INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES
      ('p-ksk','a','i-orn','b-ksk','KSK','Kasko Paket'),('p-trf','a','i-orn','b-trf','TRF','Zorunlu Trafik'),
      ('p-sg','a','i-orn','b-sg','SG','Sağlık Paket'),('p-den','a','i-den','b-ksk','DKS','Kasko Mini'),('p-den2','a','i-den','b-ksk','DKS2','Kasko Maxi');
    INSERT INTO payment_methods(id,agency_id,code,name) VALUES('pay','a','NAKIT','Nakit');
  `);
  return { raw, db: sqliteImportDb(raw) };
}

async function plan(db: ImportDb, text: string, m: ImportMapping = mapping): Promise<ImportPlan> {
  const { rows, missing } = mapRows(parseCsv(text, m.delimiter), m);
  expect(missing).toEqual([]);
  const ctx = await resolveContext(db, 'a', OWNER);
  return buildPlan(db, ctx, m, sha256Hex(text), rows);
}

const count = (raw: DatabaseSync, table: string) =>
  (raw.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
const decisions = (p: ImportPlan) => p.rows.map((r) => [r.rowNo, r.decision, ...r.reasons]);

describe('kaynak okuma', () => {
  it('başlık sırasından ve ayraçtan bağımsız eşler; eksik sütunu bildirir', () => {
    const shuffled = [...HEADER].reverse();
    const a = mapRows(parseCsv(csv(BASE)), mapping).rows;
    const b = mapRows(parseCsv(csv(BASE, shuffled, ',')), mapping).rows;
    expect(b.map((r) => r.values)).toEqual(a.map((r) => r.values));
    expect(
      mapRows(
        parseCsv(
          csv(
            BASE,
            HEADER.filter((h) => h !== 'Bitiş'),
          ),
        ),
        mapping,
      ).missing,
    ).toEqual(['endDate']);
    // Alternatif başlık adı da kabul edilir.
    const alt = HEADER.map((h) => (h === 'Ad Soyad / Unvan' ? 'MÜŞTERİ' : h));
    expect(mapRows(parseCsv(csv(BASE, alt)), mapping).missing).toEqual([]);
  });

  it('tırnaklı alan, gömülü satır sonu ve boş satırları çözer', () => {
    expect(parseCsv('a;b\r\n"x;1";"satır\nsonu"\r\n\r\n;\r\n')).toEqual([
      ['a', 'b'],
      ['x;1', 'satır\nsonu'],
    ]);
    expect(() => parseCsv('a\n"kapanmayan')).toThrow('CSV_UNTERMINATED_QUOTE');
  });

  it('tarihleri katı doğrular', () => {
    expect(parseDate('31.12.2026')).toBe('2026-12-31');
    expect(parseDate('2026-02-29')).toBe('INVALID');
    expect(parseDate('13/13/2026')).toBe('INVALID');
    expect(parseDate('1.1.1980')).toBe('INVALID');
    expect(parseDate('')).toBeNull();
  });

  it('SQL literal kaçışı güvenlidir', () => {
    expect(literal("O'Brien")).toBe("'O''Brien'");
    expect(inline({ sql: 'SELECT ?,?', params: ['?', null] })).toBe("SELECT '?',NULL;");
    expect(() => literal(1.5)).toThrow('NON_INTEGER_LITERAL');
  });
});

describe('plan kararları', () => {
  it('yalnız aktif OWNER plan kurabilir; acenteler arası sızma yok', async () => {
    const { db } = seed();
    await expect(resolveContext(db, 'a', MEMBER)).rejects.toThrow('ACTOR_MUST_BE_ACTIVE_OWNER');
    await expect(resolveContext(db, 'a', 'yabanci@example.invalid')).rejects.toThrow(
      'ACTOR_MUST_BE_ACTIVE_OWNER',
    );
    await expect(resolveContext(db, 'a', OWNER.toUpperCase())).resolves.toMatchObject({
      actorMembershipId: 'm-owner',
    });
  });

  it('bireysel, kurumsal, iletişimli ve tek adlı müşteriyi doğru kararla planlar', async () => {
    const { db } = seed();
    const p = await plan(db, csv(BASE));
    expect(decisions(p)).toEqual([
      [1, 'CREATE'],
      [2, 'CREATE', 'ASSIGNEE_DEFAULTED'],
      [3, 'CREATE', 'ASSIGNEE_DEFAULTED'],
      [4, 'CREATE', 'ASSIGNEE_DEFAULTED'],
      [5, 'CREATE', 'ASSIGNEE_DEFAULTED'],
    ]);
    expect(p.rows[0]!.create!.assigneeMembershipId).toBe('m-member');
    // Aynı müşteri numarası tek müşteriye bağlanır.
    expect(p.rows[0]!.customerId).toBe(p.rows[1]!.customerId);
    expect(p.rows[2]!.create!.row.customer).toMatchObject({
      type: 'COMPANY',
      firstName: null,
      companyTitle: 'Deneme Ticaret A.Ş.',
    });
    expect(p.expected).toMatchObject({
      newCustomers: 4,
      newPolicies: 5,
      premiumMinorByCurrency: { TRY: 125050 + 80000 + 1234567 + 125050, USD: 10000 },
    });
    // Aynı girdi aynı planı üretir.
    expect((await plan(db, csv(BASE))).planSha256).toBe(p.planSha256);
  });

  it('hatalı, eksik, belirsiz ve çelişen satırları ayırır', async () => {
    const { db } = seed();
    const rows: Row[] = [
      row({ 'Ad Soyad / Unvan': 'Bir', 'Poliçe No': 'X-1', Başlangıç: '31.02.2026' }),
      row({ 'Ad Soyad / Unvan': 'İki', 'Poliçe No': 'X-2', 'Brüt Prim': '12.500' }),
      row({ 'Ad Soyad / Unvan': 'Üç', 'Poliçe No': 'X-3', Bitiş: '' }),
      row({
        'Ad Soyad / Unvan': 'Dört',
        'Poliçe No': 'X-4',
        Başlangıç: '01.01.2027',
        Bitiş: '01.01.2026',
      }),
      row({
        'Ad Soyad / Unvan': 'Beş',
        'Poliçe No': 'X-5',
        'Sigorta Şirketi': 'Bilinmeyen Sigorta',
      }),
      row({ 'Ad Soyad / Unvan': 'Altı', 'Poliçe No': 'X-6', 'Sigorta Şirketi': 'Deneme Sigorta' }),
      row({ 'Ad Soyad / Unvan': 'Yedi', 'Poliçe No': 'X-7', Branş: 'Sağlık' }),
      row({ 'Ad Soyad / Unvan': 'Sekiz', 'Poliçe No': 'X-8', 'Müşteri Tipi': 'Vakıf' }),
      row({
        'Ad Soyad / Unvan': 'Dokuz',
        'Poliçe No': 'X-9',
        Telefon: 'ara',
        'E-posta': 'yok',
        Temsilci: 'ayrilan@example.invalid',
      }),
      row({ 'Ad Soyad / Unvan': 'Aynı Ad', 'Poliçe No': 'X-10' }),
      row({ 'Ad Soyad / Unvan': 'Aynı Ad', 'Poliçe No': 'X-11' }),
      row({ 'Müşteri No': 'M-12', 'Ad Soyad / Unvan': 'On İki', 'Poliçe No': 'X-12' }),
      row({ 'Müşteri No': 'M-12', 'Ad Soyad / Unvan': 'On İki', 'Poliçe No': 'x 12' }),
      row({ 'Müşteri No': 'M-14', 'Ad Soyad / Unvan': 'Başka', 'Poliçe No': 'X12' }),
      row({ 'Müşteri No': 'M-9', 'Ad Soyad / Unvan': 'Ref Ad', 'Poliçe No': 'X-15' }),
      row({ 'Müşteri No': 'M-9', 'Ad Soyad / Unvan': 'Farklı Ad', 'Poliçe No': 'X-16' }),
      row({ 'Ad Soyad / Unvan': 'Döviz', 'Poliçe No': 'X-17', Döviz: '' }),
    ];
    const p = await plan(db, csv(rows));
    expect(decisions(p)).toEqual([
      [1, 'REJECT', 'START_DATE_INVALID'],
      [2, 'REVIEW', 'PREMIUM_AMBIGUOUS'],
      [3, 'REVIEW', 'END_DATE_MISSING'],
      [4, 'REJECT', 'PERIOD_REVERSED'],
      [5, 'REJECT', 'INSURER_UNKNOWN'],
      [6, 'REVIEW', 'PRODUCT_AMBIGUOUS'],
      [7, 'REVIEW', 'HEALTH_REQUIRES_SEPARATE_APPROVAL'],
      [8, 'REVIEW', 'CUSTOMER_TYPE_UNKNOWN'],
      [9, 'CREATE', 'EMAIL_INVALID_DROPPED', 'PHONE_INVALID_DROPPED', 'ASSIGNEE_UNKNOWN_DEFAULTED'],
      [10, 'REVIEW', 'CUSTOMER_IDENTITY_INSUFFICIENT', 'ASSIGNEE_DEFAULTED'],
      [11, 'REVIEW', 'CUSTOMER_IDENTITY_INSUFFICIENT', 'ASSIGNEE_DEFAULTED'],
      [12, 'CREATE', 'ASSIGNEE_DEFAULTED'],
      [13, 'SKIP', 'DUPLICATE_IN_SOURCE', 'ASSIGNEE_DEFAULTED'],
      [14, 'CONFLICT', 'DUPLICATE_POLICY_CONFLICTING', 'ASSIGNEE_DEFAULTED'],
      [15, 'CREATE', 'ASSIGNEE_DEFAULTED'],
      [16, 'REVIEW', 'CUSTOMER_REF_NAME_MISMATCH', 'ASSIGNEE_DEFAULTED'],
      [17, 'REVIEW', 'CURRENCY_UNCONFIRMED'],
    ]);
  });

  it('kaynak referansı olmayan mevcut poliçeyle çakışmayı CONFLICT bırakır', async () => {
    const { raw, db } = seed();
    raw.exec(`INSERT INTO customers(id,agency_id,type,display_name,assignee_membership_id) VALUES('c-man','a','INDIVIDUAL','Elle Girilen','m-owner');
      INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
      VALUES('pol-man','a','c-man','i-orn','p-ksk','b-ksk','pay','m-owner','KSK-0001','KSK0001','2026-01-01','2027-01-01',1,'TRY');`);
    const p = await plan(db, csv(BASE));
    expect(p.rows[0]).toMatchObject({
      decision: 'CONFLICT',
      reasons: ['EXISTING_POLICY_WITHOUT_SOURCE_REF'],
    });
  });
});

describe('yazma, devam ve mutabakat', () => {
  it('yazar, mutabakat verir; aynı dosyanın ikinci koşusu yeni satır üretmez', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    const first = await commitPlan(db, p, { chunkSize: 2 });
    expect(first).toMatchObject({
      committedThisRun: 5,
      failedThisRun: 0,
      pending: 0,
      stoppedForBudget: false,
    });
    expect([
      count(raw, 'customers'),
      count(raw, 'policies'),
      count(raw, 'external_customer_references'),
      count(raw, 'policy_external_references'),
    ]).toEqual([4, 5, 2, 5]);
    const rec = await reconcile(db, 'a', first.batchId);
    expect(rec).toMatchObject({
      ok: true,
      status: 'COMMITTED',
      brokenLinks: 0,
      byStatus: { COMMITTED: 5 },
    });
    expect(rec.committedPremiumMinorByCurrency).toEqual(p.expected.premiumMinorByCurrency);
    // Poliçe→müşteri bağı ve temsilci eşlemesi.
    expect(
      raw
        .prepare(
          `SELECT assignee_membership_id a FROM policies WHERE normalized_policy_number='KSK0001'`,
        )
        .get(),
    ).toEqual({ a: 'm-member' });
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // Denetim kaydı: parti başına bir olay, kişisel veri yok.
    const audits = raw
      .prepare(`SELECT action,outcome,metadata_json FROM audit_events WHERE target_id=?`)
      .all(first.batchId) as { metadata_json: string }[];
    expect(audits).toHaveLength(3);
    expect(audits.map((a) => a.metadata_json).join()).not.toMatch(/Örnek|Deneme|example|KSK/u);
    // Ham kaynak verisi içe aktarma tablolarında saklanmaz.
    const stored =
      JSON.stringify(raw.prepare('SELECT * FROM import_rows').all()) +
      JSON.stringify(raw.prepare('SELECT * FROM import_batches').all());
    expect(stored).not.toMatch(/Örnek|Deneme|Telefonlu|example|KSK-|0555/u);

    const again = await plan(db, csv(BASE));
    expect(again.planSha256).toBe(p.planSha256);
    const before = raw.prepare('SELECT count(*) n FROM audit_events').get();
    const second = await commitPlan(db, again);
    expect(second).toMatchObject({ batchId: first.batchId, committedThisRun: 0, pending: 0 });
    expect([count(raw, 'customers'), count(raw, 'policies')]).toEqual([4, 5]);
    expect(raw.prepare('SELECT count(*) n FROM audit_events').get()).toEqual(before);
  });

  it('günlük tavanda durur, ertesi gün aynı planla kaldığı yerden tamamlar', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    const day1 = () => new Date('2026-12-08T10:00:00.000Z');
    // 2 satırlık parti tahmini 2×40+8 = 88 yazım (+ hazırlık yazımları); tavan yalnız bir partiye izin verir.
    const half = await commitPlan(db, p, { chunkSize: 2, maxRowsWrittenPerDay: 130, now: day1 });
    expect(half).toMatchObject({ committedThisRun: 2, pending: 3, stoppedForBudget: true });
    expect(count(raw, 'policies')).toBe(2);
    expect((await reconcile(db, 'a', half.batchId)).ok).toBe(false);
    // Aynı gün ikinci deneme tavanı aşmaz.
    expect(
      await commitPlan(db, p, { chunkSize: 2, maxRowsWrittenPerDay: 130, now: day1 }),
    ).toMatchObject({
      committedThisRun: 0,
      stoppedForBudget: true,
    });

    // Yarım partiden sonra yeniden kurulan plan değişmez (kendi yazdığı poliçeler MATCH sayılmaz).
    const resumed = await plan(db, csv(BASE));
    expect(resumed.planSha256).toBe(p.planSha256);
    const rest = await commitPlan(db, resumed, {
      chunkSize: 2,
      maxRowsWrittenPerDay: 100_000,
      now: () => new Date('2026-12-09T10:00:00.000Z'),
    });
    expect(rest).toMatchObject({ batchId: half.batchId, committedThisRun: 3, pending: 0 });
    expect([count(raw, 'customers'), count(raw, 'policies')]).toEqual([4, 5]);
    expect((await reconcile(db, 'a', half.batchId)).ok).toBe(true);
    expect(
      raw.prepare('SELECT utc_day,rows_committed FROM import_runs ORDER BY started_at,rowid').all(),
    ).toEqual([
      { utc_day: '2026-12-08', rows_committed: 2 },
      { utc_day: '2026-12-08', rows_committed: 0 },
      { utc_day: '2026-12-09', rows_committed: 3 },
    ]);
  });

  it('yenileme üretimiyle ortak arka plan tavanına uyar ve kendi yazımını deftere işler (Y4)', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    // Aynı UTC gününde yenileme üretimi ortak tavanın neredeyse tamamını kullanmış.
    raw
      .prepare(
        `INSERT INTO daily_write_budget(utc_day,source,rows_written,updated_at)
         VALUES('2026-12-08','RENEWAL_GENERATION',49990,'2026-12-08T09:00:00.000Z')`,
      )
      .run();
    const logs: string[] = [];
    const blocked = await commitPlan(db, p, {
      maxRowsWrittenPerDay: 40_000,
      now: () => new Date('2026-12-08T10:00:00.000Z'),
      log: (line) => logs.push(line),
    });
    expect(blocked).toMatchObject({
      committedThisRun: 0,
      stoppedForBudget: true,
      rowsWrittenToday: 0,
    });
    expect(count(raw, 'policies')).toBe(0);
    expect(logs.join('\n')).toMatch(/ortak arka plan tavanı/u);

    const done = await commitPlan(db, p, { now: () => new Date('2026-12-09T10:00:00.000Z') });
    expect(done).toMatchObject({ committedThisRun: 5, pending: 0, stoppedForBudget: false });
    const ledger = raw
      .prepare(`SELECT utc_day,source,rows_written FROM daily_write_budget ORDER BY utc_day,source`)
      .all() as Array<{ utc_day: string; source: string; rows_written: number }>;
    expect(ledger.map((r) => [r.utc_day, r.source])).toEqual([
      ['2026-12-08', 'RENEWAL_GENERATION'],
      ['2026-12-09', 'IMPORT'],
    ]);
    expect(ledger[1]!.rows_written).toBe(done.rowsWrittenToday);
    expect(ledger[1]!.rows_written).toBeGreaterThan(0);
  });

  it('satır akıbet kayıtları da tavana sayılır; yarıda kalan kayıt ertesi gün tamamlanır', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    // 5 satır × 4 yazım = 20 > 12: kayıt aşamasında durur, hiçbir poliçe yazılmaz, parti tamamlanmış sayılmaz.
    const r1 = await commitPlan(db, p, {
      maxRowsWrittenPerDay: 12,
      now: () => new Date('2026-12-08T10:00:00.000Z'),
    });
    expect(r1).toMatchObject({ committedThisRun: 0, pending: 5, stoppedForBudget: true });
    expect(count(raw, 'import_rows')).toBe(0);
    expect(count(raw, 'policies')).toBe(0);
    expect((await reconcile(db, 'a', r1.batchId)).status).toBe('COMMITTING');
    const r2 = await commitPlan(db, p, { now: () => new Date('2026-12-09T10:00:00.000Z') });
    expect(r2).toMatchObject({ committedThisRun: 5, pending: 0, stoppedForBudget: false });
    expect((await reconcile(db, 'a', r1.batchId)).ok).toBe(true);
  });

  it('hatalı satırı ayırır, diğerlerini yazar; düzeltmeden sonra yeniden dener', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    // Plan sonrası ürün pasife alınır: trafik poliçesi yazılamaz.
    raw.exec(`UPDATE insurance_products SET status='INACTIVE' WHERE id='p-trf'`);
    const r1 = await commitPlan(db, p, { chunkSize: 5 });
    expect(r1).toMatchObject({ committedThisRun: 4, failedThisRun: 1, pending: 0 });
    const rec = await reconcile(db, 'a', r1.batchId);
    expect(rec.ok).toBe(false);
    expect(rec.failedRows).toEqual([
      { rowNo: 2, reasons: ['ASSIGNEE_DEFAULTED', expect.stringMatching(/^[A-Z_]+$/u)] },
    ]);
    expect(
      raw
        .prepare(
          `SELECT outcome,json_extract(metadata_json,'$.failed') f FROM audit_events WHERE target_id=?`,
        )
        .all(r1.batchId),
    ).toEqual([{ outcome: 'FAILURE', f: 1 }]);

    raw.exec(`UPDATE insurance_products SET status='ACTIVE' WHERE id='p-trf'`);
    const r2 = await commitPlan(db, p, { retryFailed: true });
    expect(r2).toMatchObject({ committedThisRun: 1, failedThisRun: 0, pending: 0 });
    expect((await reconcile(db, 'a', r1.batchId)).ok).toBe(true);
  });

  it('kullanıcının sonradan yaptığı düzenlemeyi ezmez; yeni dosya yalnız yeni satırları ekler', async () => {
    const { raw, db } = seed();
    const first = await commitPlan(db, await plan(db, csv(BASE)));
    expect(first.pending).toBe(0);
    raw.exec(
      `UPDATE customers SET display_name='Kullanıcı Düzeltti',phone='+905550000099' WHERE type='COMPANY'`,
    );
    raw.exec(
      `UPDATE policies SET assignee_membership_id='m-owner',gross_premium_minor=1 WHERE normalized_policy_number='KSK0001'`,
    );

    // Güncel dışa aktarım: eski satırlar + bir yeni poliçe, farklı satır sırası.
    const next = [
      row({ 'Müşteri No': 'M-1', 'Ad Soyad / Unvan': 'Örnek Kişi Bir', 'Poliçe No': 'KSK-0099' }),
      ...[...BASE].reverse(),
    ];
    const p2 = await plan(db, csv(next));
    expect(p2.expected.byDecision).toMatchObject({ CREATE: 1, MATCH: 5 });
    expect(p2.expected.newCustomers).toBe(0);
    const r2 = await commitPlan(db, p2);
    expect(r2.committedThisRun).toBe(1);
    expect([count(raw, 'customers'), count(raw, 'policies')]).toEqual([4, 6]);
    expect(
      raw.prepare(`SELECT display_name,phone FROM customers WHERE type='COMPANY'`).get(),
    ).toEqual({
      display_name: 'Kullanıcı Düzeltti',
      phone: '+905550000099',
    });
    expect(
      raw
        .prepare(
          `SELECT assignee_membership_id a,gross_premium_minor g FROM policies WHERE normalized_policy_number='KSK0001'`,
        )
        .get(),
    ).toEqual({
      a: 'm-owner',
      g: 1,
    });
    // Yeni poliçe mevcut müşteriye (aynı müşteri no) bağlandı.
    expect(
      raw
        .prepare(
          `SELECT count(DISTINCT customer_id) n FROM policies WHERE normalized_policy_number IN ('KSK0001','KSK0099')`,
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('elle başka müşteriye taşınmış poliçeyi bağ uyuşmazlığı olarak işaretler', async () => {
    const { raw, db } = seed();
    const p = await plan(db, csv(BASE));
    const target = p.rows[0]!.create!;
    raw.exec(`INSERT INTO customers(id,agency_id,type,display_name,assignee_membership_id) VALUES('c-x','a','INDIVIDUAL','Başka','m-owner');
      INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency,identity_variant)
      VALUES('${target.policyId}','a','c-x','i-orn','p-ksk','b-ksk','pay','m-owner','KSK-0001','KSK0001','2026-01-01','2027-01-01',1,'TRY',1);`);
    const r = await commitPlan(db, p);
    expect(r).toMatchObject({ committedThisRun: 4, failedThisRun: 1 });
    expect((await reconcile(db, 'a', r.batchId)).failedRows).toEqual([
      { rowNo: 1, reasons: ['POLICY_CUSTOMER_LINK_MISMATCH'] },
    ]);
  });
});
