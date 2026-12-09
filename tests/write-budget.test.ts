// @vitest-environment node
// Y4 — Ortak günlük arka plan yazma bütçesi. Sentetik veri: 15.000 aynı gün vadeli poliçe.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import miniflare from 'miniflare';
import {
  ensureRenewalForPolicy,
  RENEWAL_GENERATION_BATCH_SIZE,
  RENEWAL_GENERATION_TOUR_RESERVE,
  runScheduledRenewalGeneration,
} from '../src/server/renewals/generation';
import {
  BACKGROUND_DAILY_WRITE_CAP,
  D1_FREE_DAILY_WRITE_LIMIT,
  meterWrites,
  readWriteBudget,
  summarizeWriteBudget,
} from '../src/server/write-budget';

const { Miniflare, convertV4MiniflareOptions } = miniflare;
const root = resolve(__dirname, '..');
const POLICIES = 15_000;

describe('Y4 arka plan yazma bütçesi', () => {
  let mf: miniflare.Miniflare;
  let db: D1Database;
  const run = (sql: string) => db.prepare(sql).run();

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-24T06:00:00.000Z'));
    mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: 'export default {fetch(){return new Response()}}',
        d1Databases: { DB: '00000000-0000-0000-0000-000000000046' },
      }),
    );
    db = await mf.getD1Database('DB');
    for (const file of readdirSync(resolve(root, 'db/migrations'))
      .filter((name) => /^\d{4}_.*\.sql$/.test(name))
      .sort())
      for (const statement of readFileSync(resolve(root, 'db/migrations', file), 'utf8')
        .split('--> statement-breakpoint')
        .map((part) => part.trim())
        .filter(Boolean))
        await run(statement);
    // Acente kurulum sırası: PROVISIONING → davetli sahip → kimlik → etkin kullanıcı/üyelik → ACTIVE.
    await run(`INSERT INTO agencies (id,status) VALUES ('agency-a','PROVISIONING')`);
    await run(`INSERT INTO users (id,status) VALUES ('user-a','INACTIVE')`);
    await run(`INSERT INTO agency_memberships
      (id,agency_id,user_id,type,status,permission_version,invitation_email,invitation_expires_at)
      VALUES ('member-a','agency-a','user-a','OWNER','INVITED',1,'owner@example.invalid','2099-01-01T00:00:00.000Z')`);
    await run(`INSERT INTO auth_identities (id,user_id,issuer,subject,verified_email,status)
      VALUES ('identity-a','user-a','https://access.test','subject-a','owner@example.invalid','ACTIVE')`);
    await run(`UPDATE users SET status='ACTIVE',version=2 WHERE id='user-a'`);
    await run(`UPDATE agency_memberships SET status='ACTIVE',activated_at='2026-01-01T00:00:00.000Z',
      version=2,permission_version=2 WHERE id='member-a'`);
    await run(`UPDATE agencies SET status='ACTIVE',bootstrap_completed_at='2026-01-01T00:00:00.000Z',
      activated_at='2026-01-01T00:00:00.000Z',version=2 WHERE id='agency-a'`);
    await run(`INSERT INTO customers (id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
      VALUES ('customer-a','agency-a','INDIVIDUAL','Sentetik Müşteri','Sentetik','Müşteri','member-a')`);
    await run(
      `INSERT INTO insurers (id,agency_id,code,name) VALUES ('insurer-a','agency-a','INS-A','Sigortacı')`,
    );
    await run(`INSERT INTO insurance_branches (id,agency_id,code,name,data_classification)
      VALUES ('branch-a','agency-a','AUTO','Oto','GENERAL')`);
    await run(`INSERT INTO insurance_products (id,agency_id,insurer_id,branch_id,code,name)
      VALUES ('product-a','agency-a','insurer-a','branch-a','AUTO-A','Oto')`);
    await run(`INSERT INTO payment_methods (id,agency_id,code,name,supports_installments,max_installments)
      VALUES ('cash-a','agency-a','CASH','Nakit',0,12)`);
    await run(
      `INSERT INTO agency_settings (id,agency_id,default_insurer_id) VALUES ('settings-a','agency-a','insurer-a')`,
    );
    // 15.000 poliçenin hepsi aynı gün (30 gün sonra) bitiyor.
    await run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${POLICIES})
      INSERT INTO policies
        (id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,
         policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
      SELECT 'bulk-'||i,'agency-a','customer-a','insurer-a','product-a','branch-a','cash-a','member-a',
        'BULK-'||i,'BULK'||i,'2026-01-01','2026-10-24',10000,'TRY' FROM n`);
    await run(`INSERT INTO renewal_generation_cursors (agency_id,last_successful_local_date,version)
      VALUES ('agency-a','2026-09-20',1)`);
  }, 120_000);

  afterAll(async () => {
    vi.useRealTimers();
    await mf.dispose();
  });

  const ledger = async () =>
    (
      await db
        .prepare(
          `SELECT utc_day,source,rows_written FROM daily_write_budget ORDER BY utc_day,source`,
        )
        .all<{ utc_day: string; source: string; rows_written: number }>()
    ).results;
  const renewals = async () =>
    (await db.prepare('SELECT count(*) AS n FROM renewal_opportunities').first<{ n: number }>())!.n;

  it('tavan kullanıcıya en az yarı payı bırakır; sıfırlanma bir sonraki 00:00 UTC', () => {
    expect(BACKGROUND_DAILY_WRITE_CAP * 2).toBeLessThanOrEqual(D1_FREE_DAILY_WRITE_LIMIT);
    const s = summarizeWriteBudget(
      [
        { source: 'RENEWAL_GENERATION', rows_written: 30_000 },
        { source: 'IMPORT', rows_written: 15_000 },
        { source: 'UNKNOWN', rows_written: 99_999 },
      ],
      new Date('2026-12-08T23:59:59.000Z'),
    );
    expect(s).toMatchObject({
      used: 45_000,
      remaining: 5_000,
      resetsAt: '2026-12-09T00:00:00.000Z',
    });
  });

  it('ölçer run/all/batch yazımlarını toplar, okumaları saymaz', async () => {
    const meter = meterWrites(db);
    await meter.db.prepare('SELECT count(*) FROM policies').all();
    expect(meter.rowsWritten()).toBe(0);
    await meter.db.batch([
      meter.db.prepare(`INSERT INTO daily_write_budget VALUES('2026-01-01','IMPORT',1,'x')`),
      meter.db.prepare(`INSERT INTO daily_write_budget VALUES('2026-01-02','IMPORT',1,'x')`),
    ]);
    await meter.db
      .prepare(`DELETE FROM daily_write_budget WHERE utc_day<?`)
      .bind('2026-02-01')
      .run();
    expect(meter.rowsWritten()).toBeGreaterThanOrEqual(4);
  });

  it('15.000 aynı gün vadeli poliçede hiçbir gün tavanı aşmaz, iş ertesi güne devreder ve kullanıcı yazımı çalışır', async () => {
    // Gerçek tavanla 15.000 poliçe binlerce tur sürer; aynı kural küçük tavanla gün gün sınanır.
    const cap = 3_000;
    const days = ['2026-09-24', '2026-09-25', '2026-09-26'];
    const perTour: number[] = [];
    const createdByDay: number[] = [];
    for (const day of days) {
      vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
      const before = await renewals();
      for (let i = 0; i < 200; i++) {
        const r = await runScheduledRenewalGeneration(db, i > 0, { dailyCap: cap });
        if (r.deferredForBudget) break;
        perTour.push(r.rowsWritten);
      }
      createdByDay.push((await renewals()) - before);
      const budget = await readWriteBudget(db, new Date(), cap);
      // Kural: kalan bütçe tur rezervinin altına inince yeni tur başlamaz.
      expect(budget.used).toBeLessThanOrEqual(cap);
      expect(budget.remaining).toBeLessThan(RENEWAL_GENERATION_TOUR_RESERVE);
      // Tavan dolduktan sonra tur başlamaz ve sıra işareti bile yazılmaz.
      const usedAfter = budget.used;
      expect(await runScheduledRenewalGeneration(db, true, { dailyCap: cap })).toMatchObject({
        deferredForBudget: true,
        rowsWritten: 0,
      });
      expect((await readWriteBudget(db, new Date(), cap)).used).toBe(usedAfter);
    }
    // Her gün iş ilerledi, kaldığı yerden devam etti; yinelenen yenileme yok.
    expect(createdByDay.every((n) => n > 0)).toBe(true);
    const total = await renewals();
    expect(total).toBe(createdByDay.reduce((a, b) => a + b, 0));
    expect(
      (await db
        .prepare(
          'SELECT count(*) AS n FROM (SELECT expiring_policy_id FROM renewal_opportunities GROUP BY 1 HAVING count(*)>1)',
        )
        .first<{ n: number }>())!.n,
    ).toBe(0);
    // Ölçülen tur maliyeti rezervin altında: gerçek tavanda gün sonu aşımı olamaz.
    const maxTour = Math.max(...perTour);
    expect(maxTour).toBeGreaterThan(0);
    expect(maxTour).toBeLessThanOrEqual(RENEWAL_GENERATION_TOUR_RESERVE);
    const rows = await ledger();
    expect(rows.map((r) => r.utc_day)).toEqual(days);
    expect(rows.every((r) => r.source === 'RENEWAL_GENERATION' && r.rows_written <= cap)).toBe(
      true,
    );

    // Kullanıcı tetikli yazım (poliçe kaydında yenileme açma) bütçeden bağımsızdır.
    expect(await ensureRenewalForPolicy(db, 'agency-a', `bulk-${POLICIES}`)).toBe('CREATED');

    // Gerçek tavanla projeksiyon (yerel ölçüm): gün üst sınırı tavanı geçemez, çünkü tur ancak kalan
    // bütçe rezerve (≥ ölçülen en pahalı tur) yettiğinde başlar. Dakikada bir tur: en fazla 1440 tur/gün.
    const toursPerDay = Math.min(
      1440,
      Math.floor((BACKGROUND_DAILY_WRITE_CAP - RENEWAL_GENERATION_TOUR_RESERVE) / maxTour) + 1,
    );
    const renewalsPerDay = toursPerDay * RENEWAL_GENERATION_BATCH_SIZE;
    const daysFor15k = Math.ceil(POLICIES / renewalsPerDay);
    expect(BACKGROUND_DAILY_WRITE_CAP).toBeLessThanOrEqual(60_000);
    // Varsayılan yenileme penceresi 30 gün: aynı gün vadeli 15.000 poliçe pencere içinde biter.
    expect(daysFor15k).toBeLessThanOrEqual(30);
    console.info(
      JSON.stringify({
        localRowsWrittenPerRenewal: maxTour / RENEWAL_GENERATION_BATCH_SIZE,
        maxTourRowsWritten: maxTour,
        reserve: RENEWAL_GENERATION_TOUR_RESERVE,
        projectedRenewalsPerDay: renewalsPerDay,
        projectedDaysFor15k: daysFor15k,
      }),
    );
  }, 300_000);
});
