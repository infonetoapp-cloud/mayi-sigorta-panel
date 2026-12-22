// Opt-in real-browser smoke, not part of the historical Vitest suite.
// Uses the canonical disposable local demo + real login, never mocked auth.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { demoCertificate, serveDemo } from '../../scripts/demo/https-server.mjs';
const { URL, URLSearchParams } = globalThis;
let stage = 'setup',
  browser,
  demo,
  tls,
  server,
  directory;
const passwords = Array.from({ length: 3 }, () => randomBytes(24).toString('hex'));
const profileEvidence = resolve('dist/release-audit/customer-profile');
const profileOnly = process.argv.includes('--profile-only');
const cardOnly = process.argv.includes('--customer-card-only');
const nextCycleOnly = process.argv.includes('--next-cycle-only');
const deliveryOnly = process.argv.includes('--delivery-only');
const scaleOnly = process.argv.includes('--portfolio-scale-only');
const sharedWorkOnly = process.argv.includes('--shared-work-only');
const queueOnly = process.argv.includes('--queue-only');
const offerOnly = process.argv.includes('--customer-offer-only');
const demographicsOnly = process.argv.includes('--customer-demographics-only');
const recoveryRestoreOnly = process.argv.includes('--recovery-restore-only');
const recoveryCancelOnly = process.argv.includes('--recovery-cancel-only') || recoveryRestoreOnly;
const recoveryFollowupOnly =
  process.argv.includes('--recovery-followup-only') || recoveryCancelOnly;
const recoveryCancellationFirst = process.argv.includes('--recovery-cancel-conflict-only');
const recoveryTimeConflict = process.argv.includes('--recovery-reschedule-conflict-only');
const recoveryConflictOnly =
  process.argv.includes('--recovery-complete-conflict-only') ||
  recoveryCancellationFirst ||
  recoveryTimeConflict;
const recoveryOpenOnly = process.argv.includes('--recovery-open-only') || recoveryConflictOnly;
const renewalAnalysisOnly =
  process.argv.includes('--renewal-analysis-only') || recoveryFollowupOnly || recoveryOpenOnly;

async function checkDelivery(page, index) {
  const host = 'https://localhost:8443';
  const width = [1440, 390, 320][index];
  const button = (name) => page.getByRole('button', { name, exact: true });
  const fit = async () =>
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
      stage,
    );
  await page.setViewportSize({ width, height: 880 });
  if (index === 0) {
    stage = 'claim-create';
    await page.goto(host + '/claims?policyId=demo-policy-0&customerId=demo-customer-0');
    await button('Yeni hasar kaydı').click();
    const editor = page.getByRole('dialog');
    const lossDate = editor.getByLabel('Hasar tarihi *', { exact: true });
    await lossDate.waitFor();
    await lossDate.fill(await lossDate.getAttribute('max'));
    await editor.locator('[name="fileNumber"]').fill('TEST-HASAR-001');
    await editor.locator('textarea[name="note"]').fill('İlk görüşme tamamlandı.');
    await editor.getByRole('button', { name: 'Hasar kaydını oluştur' }).click();
    await button('Durum veya not ekle').waitFor();
    const file = new URL(page.url()).searchParams.get('file');
    assert.ok(file);
    await fit();
    stage = 'claim-update-mobile';
    await page.setViewportSize({ width: 320, height: 850 });
    await button('Durum veya not ekle').click();
    await editor.locator('textarea[name="note"]').fill('Eksperden haber bekleniyor.');
    await button('Güncellemeyi kaydet').click();
    await button('Durum veya not ekle').waitFor();
    await page.reload();
    await editor.getByText('Eksperden haber bekleniyor.', { exact: true }).first().waitFor();
    await editor.getByText('İlk görüşme tamamlandı.', { exact: true }).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get('file'), file);
    await fit();
    await button('Hasar panelini kapat').click();
    await page.getByRole('row').filter({ hasText: 'TEST-HASAR-001' }).waitFor();
    console.info('DELIVERY PASS claim create, update, reload and history');
    return;
  }
  stage = 'policy-access-' + index;
  const readonly = index === 2;
  await page.goto(host + '/policies');
  await page.getByRole('rowheader').first().waitFor();
  assert.equal(
    await page.getByRole('link', { name: 'Yeni poliçe', exact: true }).count(),
    readonly ? 0 : 1,
  );
  await page
    .getByRole('link', { name: /^DEMO-0\b/ })
    .first()
    .click();
  await page.getByRole('heading', { name: 'DEMO-0', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('link', { name: 'Poliçeyi düzenle' }).count(),
    readonly ? 0 : 1,
  );
  await fit();
  if (readonly) {
    stage = 'read-only-renewal';
    await page.goto(host + '/renewals');
    const row = page.getByRole('row').filter({ hasText: 'Deniz Yılmaz' }).first();
    const talk = row.getByRole('link', { name: 'Poliçeyi gör' });
    await talk.waitFor();
    assert.equal(await row.getByRole('button', { name: 'İşlem', exact: true }).count(), 0);
    assert.equal(await row.getByRole('link', { name: 'Teklifler', exact: true }).count(), 0);
    await talk.click();
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    for (const action of ['Poliçeyi yenile', 'Yenilenmedi olarak kaydet', 'Takip', 'Not ekle'])
      assert.equal(await button(action).count(), 0);
    assert.equal(await button('Teklif geçmişi').count(), 0);
    await fit();
    stage = 'read-only-create';
    await page.goto(host + '/customers/new');
    await page.getByRole('alert').filter({ hasText: 'Müşteri oluşturma yetkiniz yok.' }).waitFor();
    assert.equal(await page.getByRole('form', { name: 'Yeni müşteri oluşturma' }).count(), 0);
    await page.getByRole('link', { name: 'Müşteri listesine dön' }).click();
    await page.waitForURL(host + '/customers');
    for (const path of ['/policies/new', '/policies/demo-policy-0/edit']) {
      await page.goto(host + path);
      await page.getByRole('alert').filter({ hasText: 'yetkiniz yok' }).waitFor();
      assert.equal(await page.getByLabel('Poliçe numarası', { exact: true }).count(), 0);
    }
    await page.goto(host + '/customers/demo-customer-0?section=vehicles');
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Araçlar', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Araç ekle/i }).count(), 0);
  }
  console.info('DELIVERY PASS policy actions', readonly ? 'read-only' : 'employee', width);
}

async function seedLargePortfolio() {
  await demo.db
    .prepare(
      "UPDATE insurance_branches SET supports_vehicle_details=1,version=version+1 WHERE id='demo-branch'",
    )
    .run();
  const existing = await demo.db.prepare('SELECT count(*) AS total FROM policies').first('total');
  const size = 15000 - existing;
  for (let start = 1; start <= size; start += 1500) {
    const dates =
      'WITH RECURSIVE n(i) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT i+1 FROM n WHERE i<?)';
    const end = Math.min(start + 1499, size);
    await demo.db.batch([
      demo.db
        .prepare(
          `${dates} INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
        SELECT 'scale-c-'||i,'demo-agency','INDIVIDUAL','Sentetik Kayıt '||i,'Sentetik','Kayıt '||i,'demo-member-ahmet' FROM n`,
        )
        .bind(start, end),
      demo.db
        .prepare(
          `${dates} INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
        SELECT 'scale-p-'||i,'demo-agency','scale-c-'||i,'demo-insurer','demo-product','demo-branch','demo-payment','demo-member-ahmet',
        'OLC-'||i,'OLC'||i,date('now','+3 hours','-365 days','+'||(i%30)||' days'),date('now','+3 hours','+'||(i%30)||' days'),10000,'TRY' FROM n`,
        )
        .bind(start, end),
      demo.db
        .prepare(
          `${dates} INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id)
        SELECT 'scale-r-'||i,'demo-agency','scale-p-'||i,'demo-member-ahmet' FROM n`,
        )
        .bind(start, end),
    ]);
  }
  assert.equal(await demo.db.prepare('SELECT count(*) FROM policies').first('count(*)'), 15000);
}

async function checkVehicleReview(page, index) {
  const width = [1440, 390, 320][index];
  stage = 'portfolio-repair-' + width;
  await page.goto('https://localhost:8443/policies?status=VEHICLE_REVIEW');
  const rows = page.getByRole('rowheader');
  await rows.nth(19).waitFor();
  const readyMs = await page.evaluate(() => Math.round(globalThis.performance.now()));
  const search = page.getByRole('searchbox', { name: 'Poliçe ara' });
  const numbered = page.locator('.policy-number-link');
  const numbers = async () => (await numbered.allTextContents()).map((s) => s.trim());
  const response = () =>
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/policies?') &&
        r.url().includes('vehicleReview=required') &&
        r.url().includes('search=OLC-1'),
    );
  const filtered = response();
  await search.fill('OLC-1');
  await search.press('Enter');
  assert.equal((await filtered).status(), 200);
  await rows.nth(19).waitFor();
  const first = await numbers();
  assert.ok(first.every((no) => no.startsWith('OLC-1')));
  const next = response();
  await page.getByRole('button', { name: 'Sonraki sayfa' }).click();
  assert.equal((await next).status(), 200);
  await rows.nth(19).waitFor();
  const second = await numbers();
  assert.equal(new Set([...first, ...second]).size, 40);
  const listUrl = page.url();
  assert.ok(new URL(listUrl).searchParams.get('cursor'));
  const slot = [7, 19, 0][index];
  const selected = second[slot];
  const suffix = selected.slice(4);
  const vehicle = 'correct-' + suffix;
  for (const id of [vehicle, 'other-' + suffix]) {
    const plate = (id === vehicle ? '34 T ' : '06 Y ') + suffix;
    await demo.db
      .prepare(
        "INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate) VALUES(?,'demo-agency',?,?,?)",
      )
      .bind(id, 'scale-c-' + suffix, JSON.stringify({ plate }), plate.replaceAll(' ', ''))
      .run();
  }
  await rows.nth(slot).getByRole('link').click();
  const region = page.getByRole('region', { name: 'Poliçenin aracı' });
  await region.getByRole('combobox').selectOption(vehicle);
  await region.getByRole('button', { name: 'Poliçenin aracını kaydet' }).click();
  await region.getByText('Araç bilgisi kaydedildi ve güncel kayıt doğrulandı.').waitFor();
  const then = Date.now();
  await page.getByRole('link', { name: 'Poliçe listesine dön' }).click();
  await rows.nth(19).waitFor();
  await page.locator('.policy-number-link:focus').waitFor({ timeout: 5000 });
  const returnMs = Date.now() - then;
  assert.equal(page.url(), listUrl);
  assert.equal(await search.inputValue(), 'OLC-1');
  const after = await numbers();
  assert.deepEqual(
    after.slice(0, 19),
    second.filter((no) => no !== selected),
  );
  assert.equal(new Set([...first, ...second, ...after]).size, 41);
  assert.equal((await page.locator('.policy-number-link:focus').textContent()).trim(), after[slot]);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  const more = response();
  await page.getByRole('button', { name: 'Sonraki sayfa' }).click();
  assert.equal((await more).status(), 200);
  await rows.nth(19).waitFor();
  assert.equal(new Set([...first, ...after, ...(await numbers())]).size, 60);
  assert.equal(
    (
      await demo.db
        .prepare('SELECT state FROM renewal_opportunities WHERE id=?')
        .bind('scale-r-' + suffix)
        .first()
    ).state,
    'CONTACT_PENDING',
  );
  console.info(
    'REVIEW_UI',
    JSON.stringify({ width, readyMs, returnMs, role: index ? 'employee' : 'owner' }),
  );
}

async function verifyLargePortfolio(page, index) {
  const width = [1440, 390, 320][index];
  stage = 'portfolio-scale-' + width;
  await page.setViewportSize({ width, height: 900 });
  await page.goto('https://localhost:8443/renewals');
  const rows = page.getByRole('rowheader');
  await rows.nth(19).waitFor();
  const readyMs = await page.evaluate(() => Math.round(globalThis.performance.now()));
  assert.equal(await rows.count(), 20);
  const input = page.getByRole('searchbox', { name: 'Ad, telefon, plaka veya poliçe numarası' });
  await input.fill('OLC-14987');
  const then = Date.now();
  await input.press('Enter');
  const selected = page.getByRole('link', { name: 'Sentetik Kayıt 14987', exact: true });
  await selected.waitFor();
  const searchMs = Date.now() - then;
  assert.equal(await rows.count(), 1);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  await selected.click();
  await page.getByRole('heading', { name: 'Sentetik Kayıt 14987', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Yenilemelere dön', exact: true }).click();
  await selected.waitFor();
  assert.equal(await input.inputValue(), 'OLC-14987');
  console.info(
    'PORTFOLIO_UI',
    JSON.stringify({ width, role: index ? 'employee' : 'owner', readyMs, searchMs }),
  );
}

async function checkPortfolio(page, index) {
  // Historic report and personal calendar links preserve their original filters.
  await page.goto('https://localhost:8443/renewals?view=OPEN');
  if (index === 2) {
    stage = 'open-renewals';
    const firstConversation = page.getByRole('link', { name: 'Geçmişi gör', exact: true }).first();
    await firstConversation.waitFor();
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const list = page.getByRole('region', { name: 'Yenileme kayıtları' });
      assert(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await page.screenshot({ path: 'dist/release-audit/next-cycle/acik-' + width + '.png' });
    }
    await firstConversation.click();
    await page.getByRole('button', { name: 'Görüşmeler', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Yenilemelere dön' }).click();
    await firstConversation.waitFor();
  }
  stage = 'opportunity-shared-' + index;
  const viewFilter = page.locator('.renewal-date-filters');
  await viewFilter.waitFor();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        globalThis.requestAnimationFrame(() =>
          globalThis.requestAnimationFrame(() => resolve(true)),
        ),
      ),
  );
  if ((await viewFilter.getAttribute('open')) === null) await viewFilter.locator('summary').click();
  await viewFilter.getByRole('combobox', { name: 'Yenileme durumu' }).selectOption('PORTFOLIO');
  await page.getByRole('button', { name: 'Filtreleri uygula', exact: true }).click();
  const current = page
    .getByRole('row')
    .filter({ hasText: 'Deniz Yılmaz' })
    .getByRole('link', { name: 'Çalışmayı aç', exact: true });
  await current.waitFor();
  assert.equal(await page.getByRole('link', { name: 'Çalışmayı aç' }).count(), 4);
  await page.getByText('Tahmini', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Takibi aç', exact: true }).count(), 0);
  if (index === 2) {
    const dateFilters = page.locator('.renewal-date-filters');
    if ((await dateFilters.getAttribute('open')) === null)
      await dateFilters.locator('summary').click();
    await page.getByRole('button', { name: '16+ gün', exact: true }).click();
    if ((await dateFilters.getAttribute('open')) !== null)
      await dateFilters.locator('summary').click();
    await current.waitFor();
    const profile = page.getByRole('link', { name: 'Deniz Yılmaz', exact: true });
    stage = 'opportunity-profile';
    await profile.click();
    await page.getByRole('link', { name: 'Yenilemelere dön' }).click();
    await current.waitFor();
    assert.equal(new URL(page.url()).searchParams.get('vade'), 'later');
    stage = 'opportunity-work';
    await current.click();
    await page.getByRole('link', { name: 'Yenilemelere dön' }).click();
    await current.waitFor();
    await page.getByRole('button', { name: 'Filtreleri temizle', exact: true }).click();
    await current.waitFor();
    assert.equal(new URL(page.url()).searchParams.get('view'), 'PORTFOLIO');
    for (const width of [1440, 1024, 768, 390, 320]) {
      stage = 'opportunity-screen-' + width;
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(0, 0);
      await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: 'instant' }));
      const region = page.getByRole('region', { name: 'Yenileme kayıtları' });
      assert(await region.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await page.screenshot({
        path: 'dist/release-audit/next-cycle/acente-' + width + '.png',
        fullPage: true,
      });
      await page.getByRole('button', { name: /Deniz Yılmaz telefonunu göster/ }).click();
      const missing = region.locator('.renewal-contact').filter({ hasText: 'Telefon yok' });
      await missing.getByRole('button', { name: 'Telefon ekle', exact: true }).waitFor();
      assert(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
        ),
      );
      await page.getByRole('button', { name: /telefonunu gizle/ }).click();
      await page.getByRole('button', { name: /Mert Demir telefonunu göster/ }).click();
      await page.locator('a[href^="tel:"]').waitFor();
      assert(await region.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await page.getByRole('button', { name: /telefonunu gizle/ }).click();
    }
  }
  stage = 'opportunity-shared-link-' + index;
  await page.goto('https://localhost:8443/renewals?view=NEXT');
  await page.waitForURL('**/renewals?view=PORTFOLIO');
  assert.equal(await page.getByRole('button', { name: 'Arama takvimim' }).count(), 0);
  await current.waitFor();
}

async function seedOpportunity(page, customer, cycleDate, dueAt) {
  stage = 'next-cycle-seed';
  const source = await demo.db
    .prepare(
      `SELECT r.id renewalId,r.version renewalVersion,t.id taskId,t.version taskVersion
    FROM renewal_opportunities r JOIN tasks t ON t.renewal_id=r.id AND t.status='OPEN'
    WHERE r.expiring_policy_id=?`,
    )
    .bind('demo-policy-' + customer)
    .first();
  const seed = await page.evaluate(
    async ({ source, customer, cycleDate, dueAt }) => {
      const csrf = await (await globalThis.fetch('/api/csrf-token')).json();
      const post = async (path, body) => {
        const res = await globalThis.fetch('/api/' + path, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf.data.token,
            'Idempotency-Key': globalThis.crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        return res.json();
      };
      const sale = await post('customers/demo-customer-' + customer + '/sales-cases', {
        context: 'RENEWAL',
        renewalId: source.renewalId,
        expectedVersion: source.renewalVersion,
        expectedPrimaryTaskId: source.taskId,
        expectedPrimaryTaskVersion: source.taskVersion,
      });
      if (!sale.success) return 'create-' + sale.error.code;
      const result = await post('renewals/' + source.renewalId + '/close-lost', {
        expectedPrimaryTaskId: source.taskId,
        expectedTaskVersion: source.taskVersion,
        expectedRenewalVersion: source.renewalVersion,
        lossReasonId: 'demo-loss-price',
        lossReasonNotes: null,
        salesCycle: {
          caseId: sale.data.caseId,
          expectedCaseVersion: 1,
          notes: null,
          nextCycle: {
            mode: 'FOLLOW_UP',
            cycleDate,
            dateBasis: 'KNOWN_END_DATE',
            dueAt,
          },
        },
      });
      return result.success ? 'ok' : 'first-loss-' + result.error.code;
    },
    { source, customer, cycleDate, dueAt },
  );
  stage = 'next-cycle-' + seed;
  assert.equal(seed, 'ok');
}
async function checkNextCycle(page) {
  const year = new Date().getUTCFullYear() + 2;
  await seedOpportunity(page, 0, year + '-03-20', year + '-03-01T06:00:00.000Z');
  const open = page.getByRole('link', { name: 'Çalışmayı aç', exact: true });
  await page.goto('https://localhost:8443/renewals?view=PORTFOLIO');
  await open.waitFor();
  const first = await open.getAttribute('href');
  await open.click();
  stage = 'next-cycle-detail';
  await page.getByRole('button', { name: 'Takip zamanını değiştir', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sonuçlandır', exact: true }).click();
  await page.getByRole('button', { name: 'Bu yıl bizden almadı', exact: true }).click();
  const due = page.getByLabel('Tekrar aranacak zaman · İstanbul (zorunlu)');
  stage = 'next-cycle-form';
  await due.waitFor();
  assert.equal(await due.getAttribute('max'), year + 1 + '-03-19T23:59');
  await page.getByLabel('Poliçelendirilmedi nedeni (zorunlu)').selectOption('demo-loss-price');
  for (const width of [1440, 390, 320]) {
    stage = 'next-cycle-form-' + width;
    await page.setViewportSize({ width, height: 850 });
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
  }
  stage = 'next-cycle-save';
  await page.getByLabel('Özeti kontrol ettim, kaydet').check();
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/close-lost')),
    page.getByRole('button', { name: 'Sonucu ve takibi kaydet' }).click(),
  ]);
  assert.equal(response.status(), 200);
  const followup = (await response.json()).data.followup;
  assert.equal(followup.cycleDate, year + 1 + '-03-20');
  await page.getByText('Sonuç kaydedildi.', { exact: true }).waitFor();
  stage = 'next-cycle-return';
  await page.getByRole('link', { name: 'Yenilemelere dön' }).click();
  await open.waitFor();
  assert.equal(await open.count(), 1);
  assert.notEqual(await open.getAttribute('href'), first);
  assert.equal(await open.getAttribute('href'), '/sales-cases/' + followup.caseId);
  await page.getByText('Tahmini', { exact: true }).waitFor();
  for (const width of [320, 390, 1440]) {
    stage = 'next-cycle-list-' + width;
    await page.setViewportSize({ width, height: 850 });
    await mkdir('dist/release-audit/next-cycle', { recursive: true });
    await page.screenshot({
      path: 'dist/release-audit/next-cycle/list-' + width + '.png',
      fullPage: true,
    });
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
  }
}

async function seedPortfolio(page) {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  for (const [index, days] of [
    [2, 9],
    [4, 14],
    [6, 35],
  ]) {
    await seedOpportunity(page, index, day(days), day(days - 6) + 'T06:00:00.000Z');
  }
  await demo.db
    .prepare(
      "UPDATE customers SET phone='+905550000000', version=version+1 WHERE id='demo-customer-2'",
    )
    .run();
}

async function checkRecoveryReschedule(page, ownerPage, task, today, width) {
  const scheduledDay = new Date(today + 'T00:00:00.000Z');
  scheduledDay.setUTCDate(scheduledDay.getUTCDate() + 2);
  const day = scheduledDay.toISOString().slice(0, 10);
  const draftLabel = 'Yeni takip zamanı · İstanbul (zorunlu)';
  const noteLabel = 'Kısa not (isteğe bağlı)';
  const saveLabel = 'Takip zamanını kaydet';
  const sessions = await Promise.all(
    [page, ownerPage].map(async (session, index) => {
      await session.getByRole('button', { name: 'Takip zamanını değiştir', exact: true }).click();
      const draft = day + (index === 0 ? 'T17:00' : 'T16:00');
      const note = 'Temsilî saat taslağı ' + index;
      await session.getByLabel(draftLabel).fill(draft);
      await session.getByLabel(noteLabel).fill(note);
      return { session, draft, note };
    }),
  );
  const responses = await Promise.all(
    sessions.map(async ({ session }) => {
      const [response] = await Promise.all([
        session.waitForResponse(
          (reply) =>
            new URL(reply.url()).pathname === '/api/tasks/' + task + '/reschedule' &&
            reply.request().method() === 'POST',
        ),
        session.getByRole('button', { name: saveLabel, exact: true }).click(),
      ]);
      return response;
    }),
  );
  assert.deepEqual(responses.map((response) => response.status()).sort(), [200, 409]);
  const winnerIndex = responses.findIndex((response) => response.ok());
  const winner = sessions[winnerIndex].session;
  const loser = sessions[1 - winnerIndex];
  const receipt = (await responses[winnerIndex].json()).data;
  assert.equal(receipt.dueAt, day + (winnerIndex === 0 ? 'T14:00:00.000Z' : 'T13:00:00.000Z'));
  const recorded = loser.session.getByRole('status').filter({ hasText: 'Kayıtlı takip zamanı' });
  await recorded.waitFor();
  const recordedTime = recorded.locator('time');
  await winner.locator('time').waitFor();
  assert.equal(await recordedTime.getAttribute('datetime'), receipt.dueAt);
  assert.equal(await winner.locator('time').getAttribute('datetime'), receipt.dueAt);
  assert.equal(await loser.session.getByLabel(draftLabel).inputValue(), loser.draft);
  assert.equal(await loser.session.getByLabel(noteLabel).inputValue(), loser.note);
  assert.equal(
    await loser.session.getByRole('button', { name: 'Güncel takibi kontrol et' }).count(),
    0,
  );
  assert(await loser.session.getByRole('button', { name: saveLabel }).isEnabled());
  assert(
    await loser.session.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  const audit = await demo.db
    .prepare(
      `SELECT COUNT(*) AS writes,MAX(t.due_at) AS dueAt,MAX(t.version) AS version
      FROM audit_events e JOIN tasks t ON t.id=e.target_id AND t.agency_id=e.agency_id
      WHERE e.target_type='tasks' AND e.target_id=? AND e.action='task.general.reschedule' AND e.outcome='SUCCESS'`,
    )
    .bind(task)
    .first();
  assert.deepEqual(audit, { writes: 1, dueAt: receipt.dueAt, version: 2 });
  await loser.session.getByRole('button', { name: 'Vazgeç', exact: true }).click();
  console.info(`RECOVERY_RESCHEDULE_CONFLICT PASS width=${width}`);
}

async function checkRecoveryTaskLink(page, ownerPage) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format();
  const start = new Date(today + 'T00:00:00.000Z');
  start.setUTCDate(start.getUTCDate() - 10);
  const search = new URLSearchParams({
    period: 'closed',
    from: start.toISOString().slice(0, 10),
    to: today,
    insurer: 'demo-insurer',
    metric: 'unrecovered',
  });
  const url = 'https://localhost:8443/renewals/analysis?' + search;
  for (const [index, width] of [1440, 390, 320].entries()) {
    stage = `analysis-shared-task-${width}`;
    const finalLabel = recoveryCancellationFirst ? 'İptal edildi' : 'Tamamlandı';
    await page.setViewportSize({ width, height: 860 });
    await page.goto(url);
    const sample = index + 2;
    const customer = 'unrecovered-demo-customer-' + sample;
    const task = 'analysis-shared-task-' + sample;
    const row = page.locator('.recovery-followup-row').filter({
      has: page.getByRole('link', { name: 'Örnek Takip demo-customer-' + sample, exact: true }),
    });
    const open = row.getByRole('link', { name: 'Eski hatırlatma', exact: true });
    await open.waitFor();
    assert.equal(await open.getAttribute('href'), '/tasks/' + task);
    await open.click();
    await page.waitForURL('**/tasks/' + task);
    if (index === 0 && !ownerPage) {
      await page.getByRole('link', { name: 'Analize dön', exact: true }).click();
      await page.waitForURL(url);
      await row.getByText('Takip açık', { exact: true }).waitFor();
      await open.click();
    }
    let ownerRow;
    if (ownerPage) {
      await ownerPage.setViewportSize({ width, height: 860 });
      await ownerPage.goto(url);
      ownerRow = ownerPage.locator('.recovery-followup-row').filter({
        has: ownerPage.getByRole('link', {
          name: 'Örnek Takip demo-customer-' + sample,
          exact: true,
        }),
      });
      await ownerRow.getByRole('link', { name: 'Eski hatırlatma', exact: true }).click();
      await ownerPage.waitForURL('**/tasks/' + task);
    }
    if (recoveryTimeConflict) {
      assert(ownerPage);
      await checkRecoveryReschedule(page, ownerPage, task, today, width);
      continue;
    }
    const employeeAction = recoveryCancellationFirst ? 'Takibi iptal et' : 'Takibi tamamla';
    const employeeCommand = recoveryCancellationFirst ? 'cancel' : 'complete';
    await page.getByRole('button', { name: employeeAction, exact: true }).click();
    let completedBy = 'demo-member-ahmet';
    if (ownerPage) {
      await ownerPage.getByRole('button', { name: 'Takibi tamamla', exact: true }).click();
      const waitForWrite = (session, command) =>
        session.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/tasks/' + task + '/' + command &&
            response.request().method() === 'POST',
        );
      const employeeWrite = waitForWrite(page, employeeCommand);
      const ownerWrite = waitForWrite(ownerPage, 'complete');
      const saveEmployee = page.getByRole('button', {
        name: recoveryCancellationFirst ? 'İptali kaydet' : 'Tamamlandığını kaydet',
        exact: true,
      });
      const saveOwner = ownerPage.getByRole('button', {
        name: 'Tamamlandığını kaydet',
        exact: true,
      });
      if (recoveryCancellationFirst) {
        await saveEmployee.click();
        assert.equal((await employeeWrite).status(), 200);
        await saveOwner.click();
        assert.equal((await ownerWrite).status(), 409);
      }
      const [employeeResponse, ownerResponse] = await Promise.all(
        recoveryCancellationFirst
          ? [employeeWrite, ownerWrite]
          : [employeeWrite, ownerWrite, saveEmployee.click(), saveOwner.click()],
      );
      assert.deepEqual([employeeResponse.status(), ownerResponse.status()].sort(), [200, 409]);
      if (ownerResponse.ok()) completedBy = 'demo-member-owner';
      await ownerPage.waitForURL(url);
      await ownerRow.getByText(finalLabel, { exact: true }).waitFor();
      await ownerPage.waitForFunction(
        (id) => globalThis.document.activeElement?.getAttribute('href') === '/customers/' + id,
        customer,
      );
      assert.equal(
        await ownerPage.getByRole('form', { name: 'Takibi tamamla', exact: true }).count(),
        0,
      );
      const audit = await demo.db
        .prepare(
          `SELECT action FROM audit_events
          WHERE target_type='tasks' AND target_id=? AND action IN ('task.general.complete','task.general.cancel') AND outcome='SUCCESS'`,
        )
        .bind(task)
        .all();
      assert.deepEqual(audit.results, [{ action: 'task.general.' + employeeCommand }]);
    } else {
      await page.getByRole('button', { name: 'Tamamlandığını kaydet', exact: true }).click();
    }
    await page.waitForURL(url);
    await row.getByText(finalLabel, { exact: true }).waitFor();
    await page.waitForFunction(
      (id) => globalThis.document.activeElement?.getAttribute('href') === '/customers/' + id,
      customer,
    );
    assert.equal(await open.count(), 0);
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
    const saved = await demo.db
      .prepare(
        'SELECT id,status,assignee_membership_id,completed_by_membership_id FROM tasks WHERE customer_id=?',
      )
      .bind(customer)
      .all();
    assert.deepEqual(saved.results, [
      {
        id: task,
        status: 'COMPLETED',
        assignee_membership_id: 'demo-member-owner',
        completed_by_membership_id: completedBy,
      },
    ]);
    assert.equal(await page.getByRole('form', { name: employeeAction, exact: true }).count(), 0);
    console.info(
      `RECOVERY_TASK_LINK PASS ${ownerPage ? 'owner+employee conflict' : 'employee'} width=${width}`,
    );
  }
}

async function checkRenewalAnalysis(page, account) {
  for (const width of [1440, 390, 320]) {
    stage = `renewal-analysis-${account}-${width}`;
    await page.setViewportSize({ width, height: 860 });
    await page.getByRole('link', { name: 'Yenileme Analizi', exact: true }).click();
    await page.getByRole('heading', { name: 'Yenileme Analizi', exact: true }).waitFor();
    const filters = page.getByRole('form', { name: 'Analiz filtreleri' });
    const filterButton = page.getByText('Filtreler', { exact: true });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format();
    const nextMonth = new Date(today + 'T00:00:00.000Z');
    nextMonth.setUTCDate(nextMonth.getUTCDate() + 60);
    await filterButton.click();
    await filters.getByLabel('Başlangıç').fill(today);
    await filters.getByLabel('Bitiş').fill(nextMonth.toISOString().slice(0, 10));
    await filters.getByRole('button', { name: 'Uygula' }).click();
    await page.locator('.renewal-analysis-tile--open').waitFor();
    await filterButton.click();
    await filters.getByLabel('Sigorta şirketi').selectOption('demo-insurer');
    await filters.getByRole('button', { name: 'Uygula' }).click();
    if (!recoveryFollowupOnly) {
      const count = await page.locator('.renewal-analysis-tile--open strong').innerText();
      await page.locator('.renewal-analysis-tile--open').click();
      const recordList = page.locator('.renewal-analysis-record-list');
      const first = recordList.getByRole('link').first();
      await first.waitFor();
      const expected = await first.getAttribute('data-list-return-target');
      const filtersUrl = page.url();
      const actualCount = await recordList.getByRole('link').count();
      assert.equal(await page.locator('.analysis-overview').count(), 0);
      assert.equal(actualCount, Number(count));
      await first.click();
      await page.getByRole('link', { name: 'Analize dön', exact: true }).click();
      assert.equal(page.url(), filtersUrl);
      await page.waitForFunction(
        (target) =>
          globalThis.document.activeElement?.getAttribute('data-list-return-target') === target,
        expected,
      );
      await page.getByRole('link', { name: 'Kapanış dönemi', exact: true }).click();
      await page.getByRole('link', { name: 'Kapanış dönemi', exact: true }).evaluate((link) => {
        if (link.getAttribute('aria-current') !== 'page') throw Error('Kapanış dönemi seçilmedi');
      });
      await page
        .getByRole('link', { name: /^Yenilenmeyen/ })
        .filter({ has: page.locator('strong') })
        .first()
        .click();
      await page.getByRole('heading', { name: 'Yenilenmeyen · 1 kayıt', exact: true }).waitFor();
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilenmedi', { exact: true })
        .waitFor();
      // A chosen list replaces the summary sections; the comparison table is back on the summary.
      assert.equal(await page.getByRole('region', { name: 'Branşlara göre' }).count(), 0);
      await page.getByRole('link', { name: 'Özete dön', exact: true }).click();
      const comparison = page.getByRole('region', { name: 'Branşlara göre' });
      await comparison.getByRole('link', { name: /-100 yüzde puan fark/ }).click();
      const periodSwitch = page.getByRole('navigation', { name: 'Karşılaştırılan kayıt dönemi' });
      await periodSwitch.getByRole('link', { name: 'Bu dönem', exact: true }).waitFor();
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilenmedi', { exact: true })
        .waitFor();
      await periodSwitch.getByRole('link', { name: 'Geçen yıl', exact: true }).click();
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilendi', { exact: true })
        .waitFor();
      const priorUrl = page.url();
      await first.click();
      await page.getByRole('link', { name: 'Analize dön', exact: true }).click();
      assert.equal(page.url(), priorUrl);
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilendi', { exact: true })
        .waitFor();
      await comparison.getByRole('link', { name: /bu dönem.*%0/ }).click();
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilenmedi', { exact: true })
        .waitFor();
      await comparison.getByRole('link', { name: /geçen yıl.*%100/ }).click();
      await page
        .locator('.renewal-analysis-record')
        .getByText('Yenilendi', { exact: true })
        .waitFor();
      await page.getByRole('link', { name: 'Vade dönemi', exact: true }).press('Enter');
      await page.getByRole('link', { name: 'Geri kazanılan müşteriler 1', exact: true }).click();
      const recovered = page.getByRole('region', { name: 'Geri kazanılan müşteriler · 1 müşteri' });
      const customer = recovered.locator('.renewal-analysis-customer');
      await customer.waitFor();
      assert.equal(await customer.count(), 1);
      const customerId = await customer.getAttribute('data-list-return-target');
      assert.equal(customerId, 'demo-customer-1');
      const recoveryUrl = page.url();
      await customer.click();
      await page.waitForURL('**/customers/demo-customer-1');
      await page.getByRole('link', { name: 'Analize dön', exact: true }).click();
      assert.equal(page.url(), recoveryUrl);
      await page.waitForFunction(
        (id) => globalThis.document.activeElement?.getAttribute('data-list-return-target') === id,
        customerId,
      );
    }
    await page.getByRole('link', { name: 'Geri kazanılamayan müşteriler 9', exact: true }).click();
    const pending = page.getByRole('region', { name: 'Geri kazanılamayan müşteriler · 9 müşteri' });
    const caseCustomer =
      'unrecovered-demo-customer-' + ((2 + account * 3 + [1440, 390, 320].indexOf(width)) % 10);
    const pendingRow = pending.locator('.recovery-followup-row').filter({
      has: page.locator(`a[href="/customers/${caseCustomer}"]`),
    });
    await pendingRow.waitFor();
    assert.equal(await pendingRow.getByRole('button', { name: 'Takip planla' }).count(), 0);
    assert.equal(await pending.getByRole('button', { name: 'Takip listesi' }).count(), 0);
    assert.equal(
      await pendingRow
        .locator('a[href="/customers/' + caseCustomer + '"]')
        .first()
        .isVisible(),
      true,
    );
    await page.getByRole('link', { name: 'Özete dön', exact: true }).click();
    await page.locator('.analysis-donut [data-outcome="open"]').waitFor();
    const lastSegment = page.locator('.analysis-bar .analysis-segment').last();
    await lastSegment.hover();
    const tip = lastSegment.locator('.analysis-tip');
    await tip.waitFor();
    assert(
      await tip.evaluate((node) => {
        const bounds = node.closest('.analysis-bar-area').getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return box.left >= bounds.left - 1 && box.right <= bounds.right + 1 && box.height > 0;
      }),
    );
    const layout = await page.locator('.renewal-analysis').evaluate((el) => {
      const edge = el.getBoundingClientRect().right;
      return {
        width: el.clientWidth,
        content: el.scrollWidth,
        over: [...el.querySelectorAll('*')]
          .filter((node) => node.getBoundingClientRect().right > edge + 1)
          .slice(0, 12)
          .map((node) => [
            node.tagName,
            node.classList[0],
            Math.round(node.getBoundingClientRect().right - edge),
          ]),
      };
    });
    if (layout.content > layout.width + 1) console.error('ANALYSIS_LAYOUT', layout);
    assert(layout.content <= layout.width + 1);
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
    await page
      .getByRole('navigation', { name: 'Bulunduğunuz bölüm' })
      .getByRole('link', { name: 'Çalışma alanı', exact: true })
      .click();
    await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    console.info(`RENEWAL_ANALYSIS PASS account=${account} width=${width}`);
  }
}

async function checkCustomerDemographics(page, index) {
  const width = [1440, 390, 320][index];
  const origin = 'https://localhost:8443';
  const lastName = 'Demografi ' + width;
  const name = 'Sentetik ' + lastName;
  const manualReference = 'Temsilî Referans ' + width;
  const birthYear =
    Number(
      new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Europe/Istanbul' }).format(),
    ) - 35;
  const savedOccupation = index === 1 ? 'Tıbbi Cihaz Tasarımcısı' : 'Öğretmen';
  const changedOccupation = index === 1 ? 'Mimar' : 'Teknik Çizim Uzmanı';
  stage = 'customer-demographics-create-' + width;
  await page.setViewportSize({ width, height: 860 });
  await page.goto(origin + '/customers');
  const transferPhone = '0532000144' + index;
  await page.getByLabel('Müşteri ara', { exact: true }).fill(transferPhone);
  const addFromPhone = page.getByRole('link', { name: 'Bu numarayla müşteri ekle' });
  await addFromPhone.waitFor();
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await addFromPhone.click();
  const form = page.getByRole('form', { name: 'Yeni müşteri oluşturma' });
  await form.waitFor();
  assert.equal(await form.getByLabel('Telefon', { exact: true }).inputValue(), transferPhone);
  assert.equal(page.url(), origin + '/customers/new');
  assert.ok(
    await page.evaluate(
      (value) => !JSON.stringify(globalThis.history.state).includes(value),
      transferPhone,
    ),
  );
  stage = 'customer-duplicate-' + width;
  const countWrites = (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/customers')
      writes++;
  };
  let writes = 0;
  page.on('request', countWrites);
  const evidence = resolve('dist/release-audit/customer-create');
  await mkdir(evidence, { recursive: true });
  assert.equal(await form.getByLabel('Sigorta şirketi').count(), 0);
  assert.equal(await form.getByLabel(/Şirket müşteri no/).count(), 0);
  await form.getByLabel('Doğum tarihi').fill(birthYear + '-01-01');
  await form.getByLabel('Ad', { exact: true }).fill('Deniz');
  await form.getByLabel('Soyad', { exact: true }).fill('Yılmaz');
  await form.getByRole('button', { name: 'Müşteriyi kaydet', exact: true }).click();
  await form.getByText('Henüz kayıt oluşturulmadı.', { exact: true }).waitFor();
  assert.equal(writes, 0);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(evidence, 'match-' + width + '.png'), fullPage: true });
  const popup = page.waitForEvent('popup');
  await form.getByRole('link', { name: /Deniz Yılmaz/ }).click();
  const card = await popup;
  await card.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
  await card.close();
  assert.equal(await form.getByLabel('Doğum tarihi').inputValue(), birthYear + '-01-01');
  assert.equal(writes, 0);
  page.off('request', countWrites);
  stage = 'customer-demographics-create-' + width;
  await form.getByLabel('Ad', { exact: true }).fill('Sentetik');
  await form.getByLabel('Soyad', { exact: true }).fill(lastName);
  assert.equal(await form.getByText('Henüz kayıt oluşturulmadı.', { exact: true }).count(), 0);
  assert.equal(await form.getByLabel('T.C. kimlik no').isVisible(), true);
  await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(evidence, 'create-' + width + '.png'), fullPage: true });
  await form.locator('.customer-extra summary').click();
  await form.getByLabel('Doğum tarihi', { exact: true }).fill(birthYear + '-01-01');
  assert.equal(await form.getByRole('searchbox', { name: 'Meslek listesinde ara' }).count(), 0);
  assert.equal(await form.getByLabel('Diğer meslek').count(), 0);
  if (index === 1) {
    await form.getByLabel('Meslek', { exact: true }).selectOption('other');
    await form.getByLabel('Diğer meslek').fill(savedOccupation);
  } else {
    await form.getByLabel('Meslek', { exact: true }).selectOption({ label: savedOccupation });
  }
  const createReference = form.getByLabel('Referans kişi', { exact: true });
  if (index === 1) {
    await createReference.focus();
    await createReference.selectOption({ label: 'Ahmet' });
  } else {
    await createReference.selectOption('manual');
    await form.getByLabel('Referans kişinin adı soyadı').fill(manualReference);
  }
  await form.getByRole('button', { name: 'Müşteriyi kaydet', exact: true }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
  const top = page.locator('.customer-profile-header');
  await top.getByText(savedOccupation, { exact: true }).waitFor();
  await top.getByText(index === 1 ? 'Ahmet' : manualReference, { exact: true }).waitFor();

  stage = 'customer-demographics-edit-' + width;
  await page.getByRole('link', { name: 'İletişim', exact: true }).click();
  await page.getByRole('button', { name: 'Düzenle', exact: true }).click();
  const edit = page.getByRole('dialog');
  const editOccupation = edit.getByLabel('Meslek', { exact: true });
  assert.equal(await edit.getByRole('searchbox', { name: 'Meslek listesinde ara' }).count(), 0);
  if (index === 1) await editOccupation.selectOption(changedOccupation);
  else {
    await editOccupation.selectOption('other');
    await edit.getByLabel('Diğer meslek').fill(changedOccupation);
  }
  await edit.getByRole('button', { name: 'İletişim bilgilerini kaydet', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  await top.getByText(changedOccupation, { exact: true }).waitFor();
  await page.reload();
  await top.getByText(changedOccupation, { exact: true }).waitFor();

  stage = 'customer-demographics-filter-' + width;
  await page.getByRole('link', { name: 'Müşteri listesine dön', exact: true }).click();
  await page.getByText('Filtreler', { exact: true }).click();
  const filter = page.getByRole('form', { name: 'Müşteri filtreleri' });
  assert.equal(await filter.getByRole('searchbox', { name: 'Meslek listesinde ara' }).count(), 0);
  assert.equal(await filter.getByLabel('Meslek adıyla ara').count(), 0);
  const age = filter.getByLabel('Yaş', { exact: true });
  await age.selectOption(index === 0 ? 'exact' : index === 1 ? '35' : 'range');
  if (index === 0) await filter.getByLabel('Tam yaş', { exact: true }).fill('35');
  if (index === 2) {
    await filter.getByLabel('En küçük yaş').fill('35');
    await filter.getByLabel('En büyük yaş').fill('36');
  }
  if (index === 1)
    await filter.getByLabel('Meslek', { exact: true }).selectOption(changedOccupation);
  else {
    await filter.getByLabel('Meslek', { exact: true }).selectOption('other');
    await filter.getByLabel('Meslek adıyla ara').fill('Teknik Çizim');
  }
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/customers' &&
      url.searchParams.get('ageMin') === '35' &&
      url.searchParams.get('ageMax') === ['35', '44', '36'][index] &&
      url.searchParams.get(index === 1 ? 'occupation' : 'occupationSearch') ===
        (index === 1 ? changedOccupation : 'Teknik Çizim') &&
      (index === 1
        ? url.searchParams.has('referenceMembershipId')
        : url.searchParams.get('reference') === manualReference)
    );
  });
  if (index === 1) {
    const employee = filter.getByLabel('Referans kişi', { exact: true });
    await employee.focus();
    await employee.selectOption({ label: 'Ahmet' });
  } else await filter.getByLabel('Referans adıyla ara').fill(manualReference);
  const response = await filtered;
  assert.equal(response.status(), 200);
  await page.getByRole('link', { name, exact: true }).waitFor();
  assert.equal((await response.json()).data.items.length, 1);
  assert.equal(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
    true,
  );
  await page.getByRole('link', { name, exact: true }).click();
  await top.getByText(changedOccupation, { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Müşteri listesine dön', exact: true }).click();
  await page.getByRole('link', { name, exact: true }).waitFor();
  assert.equal(await age.inputValue(), ['exact', '35', 'range'][index]);
  console.info('CUSTOMER_DEMOGRAPHICS PASS', width, index === 0 ? 'owner' : 'employee');
}

async function verifySavedPolicy(page, kind, policyId, customerId, end, detail = false) {
  const receipt = page.getByRole('region', { name: 'Kaydedilen poliçe' });
  const opening = new Date(end + 'T00:00:00Z');
  opening.setUTCDate(opening.getUTCDate() - 30);
  for (const date of [end, opening.toISOString().slice(0, 10)]) {
    await receipt.locator('time[datetime="' + date + '"]').waitFor({ timeout: 8000 });
  }
  assert.equal(
    await receipt.getByRole('link', { name: 'Müşteri kartı' }).getAttribute('href'),
    '/customers/' + customerId + '?section=policies',
  );
  if (!detail)
    assert.equal(
      await receipt.getByRole('link', { name: 'Poliçeyi aç' }).getAttribute('href'),
      '/policies/' + policyId,
    );
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  const dir = resolve('dist/release-audit/policy-saved');
  await mkdir(dir, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: join(dir, kind + '-' + page.viewportSize().width + '.png'),
    fullPage: true,
  });
  return receipt;
}

async function issueSavedOffer(page, width, customerId, renewal) {
  const kind = renewal ? 'renewal' : 'sale';
  const number = 'ISSUE-' + kind + '-' + width;
  const dir = resolve('dist/release-audit/offer-to-policy');
  await mkdir(dir, { recursive: true });
  const snap = async (name) => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({
      path: join(dir, kind + '-' + name + '-' + width + '.png'),
      fullPage: true,
    });
  };
  stage = 'choose-' + kind + '-' + width;
  const button = (name) => page.getByRole('button', { name, exact: true });
  const revise = !renewal && width === 1440;
  assert.equal(await button('Yeni teklif tutarı gir').count(), 0);
  assert.equal(await button('Müşteri bunu seçti').count(), 0);
  await button('Poliçeleştir').waitFor({ timeout: 10000 });
  await snap('chosen');
  stage = 'transfer-' + kind + '-' + width;
  await button('Poliçeleştir').click();
  const form = page.getByRole('form', { name: 'Poliçelendirme adımları' });
  const no = form.getByLabel(/^Yeni poliçe numarası/);
  await no.waitFor({ timeout: 10000 });
  assert.equal(await form.getByLabel(/^Kayıtlı teklif/).count(), 0);
  assert.equal(await form.getByLabel(/^Sigorta şirketi/).inputValue(), 'demo-insurer');
  assert.equal(await form.getByLabel(/^Branş/).inputValue(), 'demo-branch');
  assert.equal(await form.getByLabel(/^Brüt prim/).inputValue(), revise ? '11975.25' : '12500.50');
  assert.equal(await form.getByLabel(/^Para birimi/).inputValue(), 'TRY');
  assert.equal(await form.getByLabel(/^Ödeme yöntemi/).inputValue(), 'demo-payment');
  await form.locator('details.issue-transfer summary').click();
  await form.getByLabel(/^Brüt prim/).waitFor();
  await form.locator('details.issue-transfer summary').click();
  if (!renewal) await form.getByRole('button', { name: 'Bugün', exact: true }).click();
  const start = await form.getByLabel(/^Başlangıç tarihi/).inputValue();
  const end = await form.getByLabel(/^Bitiş tarihi/).inputValue();
  assert.ok(start && end > start);
  await no.fill(number);
  await button('Tekliflere dön').click();
  await page
    .getByRole('dialog', { name: 'Poliçe taslağı açık' })
    .getByRole('button', { name: 'Forma dön' })
    .click();
  assert.equal(await no.inputValue(), number);
  await snap('form');
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  stage = 'review-' + kind + '-' + width;
  await form.getByRole('button', { name: 'Devam et', exact: true }).click();
  await form.getByText('Müşterinin kabul ettiği fiyat', { exact: true }).waitFor({ timeout: 8000 });
  await form.getByRole('button', { name: 'Geri', exact: true }).click();
  assert.equal(await no.inputValue(), number);
  assert.equal(await form.getByLabel(/^Başlangıç tarihi/).inputValue(), start);
  await form.getByRole('button', { name: 'Devam et', exact: true }).click();
  await snap('review');
  const [reply] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith(renewal ? '/close-won' : '/issue-policy') &&
        r.request().method() === 'POST',
      { timeout: 10000 },
    ),
    form.getByRole('button', { name: 'Poliçeyi kaydet', exact: true }).click(),
  ]);
  assert.ok(reply.ok(), String(reply.status()));
  const body = reply.request().postDataJSON();
  assert.ok((renewal ? body.acceptedPriceSource : body.source).revisionId);
  stage = 'verify-' + kind + '-' + width;
  await page
    .getByText(
      renewal
        ? /Yeni poliçe kaydedildi|Bu dönem için yeni poliçe kaydedildi/
        : /Poliçe kaydı doğrulandı/,
    )
    .first()
    .waitFor({ timeout: 10000 });
  const { results } = await demo.db
    .prepare(
      'SELECT customer_id,insurer_id,branch_id,gross_premium_minor,currency,start_date,end_date FROM policies WHERE policy_number=?',
    )
    .bind(number)
    .all();
  assert.deepEqual(results, [
    {
      customer_id: customerId,
      insurer_id: 'demo-insurer',
      branch_id: 'demo-branch',
      gross_premium_minor: revise ? 1197525 : 1250050,
      currency: 'TRY',
      start_date: start,
      end_date: end,
    },
  ]);
  const policy = await demo.db
    .prepare('SELECT id FROM policies WHERE policy_number=?')
    .bind(number)
    .first();
  const receipt = await verifySavedPolicy(page, kind, policy.id, customerId, end);
  await receipt.getByText(number, { exact: true }).waitFor();
  if (renewal) {
    await page.getByText('Önceki poliçenin bitişi').waitFor({ timeout: 8000 });
    assert.equal(await page.getByText(/Poliçeleştir.*devam edebilirsiniz/).count(), 0);
  }
  await page.reload();
  const linked = page.getByRole('region', { name: 'Bağlı poliçe' });
  await linked.getByText(number, { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(
    await linked.getByRole('link', { name: 'Poliçeyi aç' }).getAttribute('href'),
    '/policies/' + policy.id,
  );
  await linked.getByRole('link', { name: 'Poliçeyi aç' }).click();
  await page.getByRole('heading', { name: number, exact: true }).waitFor();
  const calendar = page.getByRole('region', { name: 'Poliçe takvimi' });
  await calendar.locator('time[datetime="' + end + '"]').waitFor();
  await calendar.getByRole('link', { name: 'Müşteri kartı' }).click();
  await page.waitForURL((url) => url.pathname === '/customers/' + customerId);
  const selectedRow = page.locator('a[href="/policies/' + policy.id + '"]');
  await selectedRow.and(page.locator(':focus')).waitFor({ timeout: 8000 });
  await selectedRow.getByText('Seçili poliçe').waitFor();
  const opening = new Date(end + 'T00:00:00Z');
  opening.setUTCDate(opening.getUTCDate() - 30);
  await selectedRow
    .locator('time[datetime="' + opening.toISOString().slice(0, 10) + '"]')
    .waitFor({ timeout: 8000 });
  await page.screenshot({
    path: resolve('dist/release-audit/policy-saved/customer-' + width + '.png'),
    fullPage: true,
  });
  console.info('OFFER_POLICY PASS', kind, width);
}

async function checkCustomerOfferContext(page, index) {
  const width = [1440, 390, 320][index];
  const origin = 'https://localhost:8443';
  const note = 'Temsilî son görüşme için primin kontrol edilmesi istendi.';
  await page.setViewportSize({ width, height: 844 });
  if (index === 0) {
    stage = 'customer-offer-seed-conversation';
    const renewal = await demo.db
      .prepare("SELECT id FROM renewal_opportunities WHERE expiring_policy_id='demo-policy-0'")
      .first();
    assert.ok(renewal?.id);
    await demo.db
      .prepare(
        `INSERT INTO renewal_interactions
        (id,agency_id,renewal_id,customer_id,outcome,channel,note,occurred_at,actor_user_id,actor_membership_id)
        VALUES('offer-context-note','demo-agency',?,'demo-customer-0','NOTE','OTHER',?,?,'demo-user-owner','demo-member-owner')`,
      )
      .bind(renewal.id, note, new Date().toISOString())
      .run();
  }
  stage = `customer-offer-create-${width}`;
  await page.goto(origin + '/customers/new');
  await page.getByLabel('Ad', { exact: true }).fill('Teklif');
  await page.getByLabel('Soyad', { exact: true }).fill(`Provası ${width}`);
  assert.equal(await page.getByLabel('Sigorta şirketi', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Kaydet ve teklif tutarı gir' }).count(), 0);
  const saved = page.waitForResponse(
    (res) => res.url().endsWith('/api/customers') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Müşteriyi kaydet', exact: true }).click();
  const customerId = (await (await saved).json()).data.id;
  await page.waitForURL('**/customers/' + customerId + '*');
  const panel = page.getByRole('dialog', { name: 'Poliçe ve görüşme özeti' });
  if (offerOnly) {
    // Seed a previously accepted price in the local demo. The live UI only reads it.
    const historicCase = (id, renewalId = null) =>
      page.evaluate(
        async ({ id, renewalId, width }) => {
          if (globalThis.location.hostname !== 'localhost') throw Error('Local demo only');
          const csrf = (await (await globalThis.fetch('/api/csrf-token')).json()).data.token;
          async function post(path, body) {
            const res = await globalThis.fetch('/api/' + path, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-csrf-token': csrf,
                'idempotency-key': globalThis.crypto.randomUUID(),
              },
              body: JSON.stringify(body),
            });
            const data = await res.json();
            if (!data.success) throw Error(path + ' ' + data.error.code);
            return data.data;
          }
          const task = renewalId
            ? (
                await (
                  await globalThis.fetch('/api/renewals/' + renewalId + '/operation-context')
                ).json()
              ).data
            : null;
          const c = await post(
            'customers/' + id + '/sales-cases',
            renewalId
              ? {
                  context: 'RENEWAL',
                  renewalId,
                  expectedVersion: task.renewalVersion,
                  expectedPrimaryTaskId: task.taskId,
                  expectedPrimaryTaskVersion: task.taskVersion,
                }
              : {
                  context: 'NEW_BUSINESS',
                  branchId: 'demo-branch',
                  cycleDate: null,
                  dateBasis: 'MANUAL',
                  followup: { dueAt: new Date(Date.now() + 86400000).toISOString() },
                },
          );
          const base = 'sales-cases/' + c.caseId;
          const p = await post(base + '/prices', {
            expectedCaseVersion: c.caseVersion,
            insurerId: 'demo-insurer',
            amountMinor: !renewalId && width === 1440 ? 1197525 : 1250050,
            currency: 'TRY',
            termsNote: null,
            offeredPeriod: null,
          });
          let version = p.caseVersion;
          for (const event of ['SHARED', 'CUSTOMER_ACCEPTED']) {
            const e = await post(base + '/price-events', {
              expectedCaseVersion: version,
              revisionId: p.revisionId,
              event,
              occurredAt: new Date().toISOString(),
              expectedTaskId: c.taskId,
              expectedTaskVersion: c.taskVersion,
            });
            version = e.caseVersion;
          }
          return c.caseId;
        },
        { id, renewalId, width },
      );
    const sale = await historicCase(customerId);
    // Even a bookmarked create URL should show only the existing record.
    await page.goto(origin + '/customers/' + customerId + '?section=sales&offer=new');
    const oldCase = page.locator('.sales-case-list a[href="/sales-cases/' + sale + '"]');
    await page.getByRole('heading', { name: 'Teklif geçmişi', exact: true }).first().waitFor();
    await page.locator('.sales-case-list').waitFor();
    assert.equal(await oldCase.count(), 1);
    await oldCase.waitFor();
    assert.equal(
      await page.getByRole('button', { name: /Yeni teklif|Teklif tutarı gir|Fiyat gir/ }).count(),
      0,
    );
    await oldCase.click();
    await issueSavedOffer(page, width, customerId, false);
    const sample = [2, 4, 3][index];
    const renewal = await demo.db
      .prepare('SELECT id FROM renewal_opportunities WHERE expiring_policy_id=?')
      .bind('demo-policy-' + sample)
      .first();
    await historicCase('demo-customer-' + sample, renewal.id);
    await page.goto(origin + '/renewals/' + renewal.id + '?section=outcomes');
    await page
      .getByRole('region', { name: 'Yenileme sonuçlandırma', exact: true })
      .waitFor({ timeout: 10000 });
    assert.equal(await page.getByRole('button', { name: 'Teklif çalışmasını aç' }).count(), 0);
    await page.goto(origin + '/renewals/' + renewal.id + '?section=quotes');
    await issueSavedOffer(page, width, 'demo-customer-' + sample, true);
  }

  stage = `customer-policy-context-${width}`;
  await page.goto(origin + '/policies/new?customerId=demo-customer-0');
  const policy = page.getByRole('form', { name: 'Poliçe sözleşme formu' });
  const number = policy.getByLabel('Poliçe numarası', { exact: true });
  const premium = policy.getByLabel('Brüt prim', { exact: true });
  await number.fill(`TASLAK-${width}`);
  await premium.fill('9876,54');
  await policy.getByRole('button', { name: 'Bugün', exact: true }).click();
  assert.equal(
    await policy.getByLabel('Başlangıç tarihi').inputValue(),
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(),
  );
  await policy.getByLabel('Başlangıç tarihi').fill('2027-03-15');
  assert.equal(await policy.getByLabel('Bitiş tarihi').inputValue(), '2028-03-15');
  await policy.getByLabel('Para birimi', { exact: true }).selectOption('EUR');
  assert.match(await policy.getByLabel('Sözleşme özeti').innerText(), /€/);
  await policy.getByLabel('Para birimi', { exact: true }).selectOption('TRY');
  await policy.getByLabel('Sigorta şirketi', { exact: true }).selectOption('demo-insurer');
  await policy.getByLabel('Branş', { exact: true }).selectOption('demo-branch');
  await policy.getByLabel('Ödeme yöntemi', { exact: true }).selectOption('demo-payment');
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  const evidence = resolve('dist/release-audit/policy-create');
  await mkdir(evidence, { recursive: true });
  await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: 'instant' }));
  await policy.getByRole('heading', { name: 'Poliçe ve dönem' }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(evidence, 'after-' + width + '.png'), fullPage: true });
  await policy.getByRole('button', { name: 'Poliçe ve görüşme özeti' }).click();
  await panel.getByText(note, { exact: true }).waitFor();
  await panel.getByText('Anadolu Sigorta · DEMO-0', { exact: true }).waitFor();
  const bounds = await panel.boundingBox();
  assert.ok(bounds && Math.abs(bounds.x + bounds.width - width) <= 1);
  assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
  await panel.getByRole('button', { name: 'Özeti kapat ve forma dön' }).click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await number.inputValue(), `TASLAK-${width}`);
  assert.equal(await premium.inputValue(), '9876,54');
  await policy.getByRole('link', { name: 'Vazgeç' }).click();
  await page.getByRole('button', { name: 'Bu ekranda kal' }).click();
  assert.equal(await number.inputValue(), `TASLAK-${width}`);
  await policy.getByRole('link', { name: 'Vazgeç' }).click();
  await page.getByRole('button', { name: 'Taslağı bırak ve ayrıl' }).click();
  await page.waitForURL('**/customers/demo-customer-0*');
  await page.goto(origin + '/policies/new');
  const picker = page.getByRole('region', { name: 'Poliçe müşterisi' });
  await picker.getByLabel('Müşteri ara').fill('Deniz');
  await picker.getByRole('link', { name: /Deniz Yılmaz/ }).click();
  await page.waitForURL('**/policies/new?customerId=demo-customer-0');
  await policy.getByText('Deniz Yılmaz', { exact: true }).waitFor();
  assert.equal(await number.inputValue(), '');
  await page.getByRole('link', { name: 'Müşteriyi değiştir' }).click();
  await picker.waitFor();
  if (offerOnly) {
    stage = 'new-customer-to-policy-' + width;
    await picker.getByRole('link', { name: 'Yeni müşteri ekle' }).click();
    await page.getByLabel('Ad', { exact: true }).fill('Poliçe');
    await page.getByLabel('Soyad', { exact: true }).fill('Denemesi ' + width);
    assert.equal(await page.getByLabel('Sigorta şirketi', { exact: true }).count(), 0);
    const customerResponse = page.waitForResponse(
      (res) => res.url().endsWith('/api/customers') && res.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Kaydet ve poliçe ekle', exact: true }).click();
    const customerId = (await (await customerResponse).json()).data.id;
    await policy.getByText('Poliçe Denemesi ' + width, { exact: true }).waitFor();
    await saveDemoPolicy(page, 'FIRST-' + width, customerId);
    await page.getByRole('link', { name: 'Müşterinin poliçelerine dön' }).click();
    await page.waitForURL('**/customers/' + customerId + '*');
    stage = 'renewal-to-independent-policy-' + width;
    const current = await demo.db
      .prepare(
        "SELECT id,state FROM renewal_opportunities WHERE expiring_policy_id='demo-policy-0'",
      )
      .first();
    await page.goto(origin + '/renewals/' + current.id);
    const more = page.getByText('Poliçe ve müşteri bilgileri', { exact: true });
    await more.waitFor();
    assert.equal(await page.getByRole('link', { name: 'Poliçe ekle', exact: true }).count(), 0);
    await more.click();
    await page.getByRole('link', { name: 'Ayrı poliçe ekle', exact: true }).click();
    await policy.getByText(/Bu poliçe ayrı kaydedilir/).waitFor();
    await saveDemoPolicy(page, 'EXTRA-' + width);
    await page.getByRole('link', { name: 'Yenilemeye dön' }).click();
    await page.waitForURL('**/renewals/' + current.id + '*');
    assert.equal(
      (
        await demo.db
          .prepare('SELECT state FROM renewal_opportunities WHERE id=?')
          .bind(current.id)
          .first()
      ).state,
      current.state,
    );
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

// Demo owner grants normal in-app access. The second employee must finish
// the first employee's case even after that account becomes inactive.
async function checkSharedWork(page, index, db) {
  const origin = 'https://localhost:8443';
  assert.equal(new URL(page.url()).origin, origin);
  if (index === 0) {
    for (const member of ['ahmet', 'ayse']) {
      await page.goto(origin + '/personnel');
      await page
        .locator('[data-personnel-trigger="demo-member-' + member + ':permissions"]')
        .first()
        .click();
      assert.equal(await page.locator('option[value=ASSIGNED]').count(), 0);
      assert.equal(await page.getByText(/Sorumlu Atama|Görev Atama/).count(), 0);
      await page.getByRole('button', { name: 'Tüm yetkileri seç', exact: true }).click();
      const saved = page.waitForResponse((res) =>
        res.url().endsWith('/api/personnel/owner/commands'),
      );
      await page.getByRole('button', { name: 'İzinleri kaydet', exact: true }).click();
      assert.equal((await saved).status(), 200);
    }
    return;
  }
  if (index === 1) {
    const created = await page.evaluate(async () => {
      const csrf = (await (await globalThis.fetch('/api/csrf-token')).json()).data.token;
      const response = await globalThis.fetch('/api/customers/demo-customer-0/sales-cases', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': globalThis.crypto.randomUUID(),
          'x-csrf-token': csrf,
        },
        body: JSON.stringify({
          context: 'NEW_BUSINESS',
          branchId: 'demo-branch',
          dateBasis: 'KNOWN_END_DATE',
          cycleDate: new Date(Date.now() + 86400000 * 4).toISOString().slice(0, 10),
          followup: { dueAt: new Date(Date.now() + 86400000).toISOString() },
          tracking: { label: 'Ortak vade denemesi' },
        }),
      });
      return response.status;
    });
    assert.equal(created, 201);
  }
  const sale = await db
    .prepare(
      "SELECT id,cycle_date FROM sales_cases WHERE customer_id='demo-customer-0' AND tracking_label='Ortak vade denemesi' AND result='OPEN'",
    )
    .first();
  assert.ok(sale);
  async function visible() {
    await page.goto(origin + '/renewals');
    const row = page.getByRole('row').filter({ hasText: 'Ortak vade denemesi' });
    await row.getByRole('link', { name: 'Poliçe ekle', exact: true }).waitFor();
    await row.getByRole('link', { name: 'Yenilenmedi', exact: true }).waitFor();
    assert.equal(await row.count(), 1);
  }
  await visible();
  if (index !== 2) return;
  await db
    .prepare(
      "UPDATE agency_memberships SET status='SUSPENDED',suspended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),version=version+1,permission_version=permission_version+1 WHERE id='demo-member-ahmet'",
    )
    .run();
  const suspended = await db
    .prepare("SELECT status FROM agency_memberships WHERE id='demo-member-ahmet'")
    .first();
  assert.equal(suspended?.status, 'SUSPENDED');
  await visible();
  const card = origin + '/customers/demo-customer-0';
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(card);
  const row = page.locator('.tracking-row').filter({ hasText: 'Ortak vade denemesi' });
  await row.getByRole('link', { name: 'Poliçe ekle', exact: true }).click();
  await page.getByLabel('Poliçe numarası', { exact: false }).first().waitFor();
  assert(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  await page.goto(card);
  await row.getByRole('link', { name: 'Yenilenmedi', exact: true }).click();
  const save = page.getByRole('button', { name: 'Yenilenmedi olarak kaydet', exact: true });
  await save.waitFor();
  assert(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
    ),
  );
  const result = page.waitForResponse((res) => res.url().endsWith('/close-lost'));
  await save.click();
  const response = await result;
  assert.equal(response.status(), 200);
  const followup = (await response.json()).data.followup;
  await page.waitForURL(card);
  await row.waitFor();
  assert.equal(await row.count(), 1);
  const check = await db
    .prepare("SELECT id,cycle_date FROM sales_cases WHERE predecessor_case_id=? AND result='OPEN'")
    .bind(sale.id)
    .all();
  assert.deepEqual(check.results, [{ id: followup.caseId, cycle_date: followup.cycleDate }]);
  assert.equal(Number(followup.cycleDate.slice(0, 4)), Number(sale.cycle_date.slice(0, 4)) + 1);
}
async function checkFollowupQueue(page, owner) {
  const target = 'https://localhost:8443/renewals/analysis?metric=unrecovered';
  for (const width of [1440, 390, 320]) {
    stage = `followup-queue-${owner ? 'owner' : 'member'}-${width}`;
    await page.setViewportSize({ width, height: 900 });
    await page.goto('https://localhost:8443/');
    await page.waitForURL('https://localhost:8443/renewals');
    assert.equal(await page.getByRole('link', { name: 'Genel Bakış', exact: true }).count(), 0);
    const trigger = page.getByRole('button', { name: 'Takip listesi', exact: true });
    await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    assert.equal(await trigger.count(), 0);
    await page.goto('https://localhost:8443/renewals?vade=near');
    await page.locator('.renewal-date-filters summary').click();
    assert.equal(
      await page.getByRole('button', { name: '0–7 gün', exact: true }).getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await trigger.count(), 0);
    for (const legacy of [
      '/today-work',
      '/today-work?queue=UNASSIGNED',
      '/today-work?queue=REASSIGNMENT',
      '/renewals?view=NEXT',
    ]) {
      await page.goto('https://localhost:8443' + legacy);
      await page.waitForURL(
        'https://localhost:8443/renewals' + (legacy.includes('NEXT') ? '?view=PORTFOLIO' : ''),
      );
      await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
      assert.equal(
        await page.getByText(/Atanmamış|Sorumlu değişmeli|Kendi işlerim|Arama takvimim/).count(),
        0,
      );
    }
    await page.goto(target);
    await page.getByRole('heading', { name: /Geri kazanılamayan müşteriler/ }).waitFor();
    assert.equal(await trigger.count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Takip planla' }).count(), 0);
    assert.equal(await page.getByText('İş yükü özeti', { exact: true }).count(), 0);
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
    await checkOperationsSettings(page, owner);
    console.info('RENEWALS_NAVIGATION PASS', owner ? 'owner' : 'employee', width);
  }
  await page
    .getByRole('navigation', { name: 'Bulunduğunuz bölüm' })
    .getByRole('link', { name: 'Çalışma alanı', exact: true })
    .click();
  await page.waitForURL('https://localhost:8443/renewals');
  await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Takip listesi' }).count(), 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, parent, label] of [
    ['/customers/demo-customer-0', '/customers', 'Müşteriler'],
    ['/policies/demo-policy-0', '/policies', 'Poliçeler'],
  ]) {
    stage = `workspace-breadcrumb-${label}`;
    await page.goto('https://localhost:8443' + path);
    const breadcrumb = page.getByRole('navigation', { name: 'Bulunduğunuz bölüm' });
    await breadcrumb.getByRole('link', { name: label + ' bölümüne dön' }).click();
    await page.waitForURL('https://localhost:8443' + parent);
    await breadcrumb.getByRole('link', { name: 'Çalışma alanı' }).click();
    await page.waitForURL('https://localhost:8443/renewals');
  }
  if (owner) {
    stage = 'claim-drawer-mobile';
    await page.setViewportSize({ width: 390, height: 900 });
    const claims = 'https://localhost:8443/claims?status=WAITING';
    await page.goto(claims);
    const create = page.getByRole('button', { name: 'Yeni hasar kaydı', exact: true });
    await create.click();
    const drawer = page.getByRole('dialog', { name: 'Yeni dosya', exact: true });
    await drawer.waitFor();
    assert.equal(page.url(), claims);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => globalThis.document.activeElement?.getAttribute('data-panel-trigger') === 'new',
    );
    assert.equal(page.url(), claims);
    await page
      .getByRole('navigation', { name: 'Bulunduğunuz bölüm' })
      .getByRole('link', { name: 'Çalışma alanı' })
      .click();
    await page.waitForURL('https://localhost:8443/renewals');
  }
}

async function checkOperationsSettings(page, owner) {
  const origin = 'https://localhost:8443';
  const mobileMenu = page.getByRole('button', { name: 'Menüyü aç', exact: true });
  if (owner) {
    if (await mobileMenu.isVisible()) await mobileMenu.click();
    await page.getByRole('link', { name: 'Acente Ayarları', exact: true }).click();
  } else {
    assert.equal(await page.getByRole('link', { name: 'Acente Ayarları', exact: true }).count(), 0);
    await page.goto(origin + '/agency-settings');
  }
  await page.getByRole('heading', { name: 'Acente Ayarları', exact: true, level: 1 }).waitFor();
  const readiness = page.getByRole('link', { name: 'Sistem Durumu', exact: true });
  if (owner) {
    const result = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/ops/readiness',
    );
    await readiness.click();
    const response = await result;
    assert.equal(response.status(), 503);
    assert.ok(response.headers()['cache-control'].includes('no-store'));
    const checks = page.getByRole('list', { name: 'İşletim kontrolleri' });
    await checks.getByText('Günlük yedek', { exact: true }).waitFor();
    await checks.getByText('Belge işleri', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Acente Ayarları’na dön', exact: true }).click();
    await readiness.waitFor();
  } else {
    assert.equal(await readiness.count(), 0);
    await page.goto(origin + '/ops/readiness');
    await page.getByRole('heading', { name: 'Erişim izni gerekli', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/agency-settings/operations');
    assert.equal((await page.request.get(origin + '/api/ops/readiness')).status(), 403);
  }
}

async function saveDemoPolicy(page, policyNumber, customerId = 'demo-customer-0') {
  for (const [label, value] of [
    ['Sigorta şirketi', 'demo-insurer'],
    ['Branş', 'demo-branch'],
    ['Ödeme yöntemi', 'demo-payment'],
  ]) {
    await page.getByLabel(label, { exact: true }).selectOption(value);
  }
  await page.getByText('Ürün otomatik seçildi.', { exact: true }).waitFor();
  await page.getByLabel('Poliçe numarası', { exact: true }).fill(policyNumber);
  await page.getByLabel('Başlangıç tarihi', { exact: true }).fill('2027-01-01');
  await page.getByLabel('Bitiş tarihi', { exact: true }).fill('2027-12-31');
  await page.getByLabel('Brüt prim', { exact: true }).fill('1234.56');
  const savedResponse = page.waitForResponse(
    (res) => res.url().endsWith('/api/policies') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Poliçeyi oluştur', exact: true }).click();
  const saved = await savedResponse;
  assert.equal(saved.status(), 201);
  const savedPolicy = (await saved.json()).data;
  assert.equal(savedPolicy.customerId, customerId);
  await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
  await verifySavedPolicy(page, 'direct', savedPolicy.id, customerId, '2027-12-31', true);
  return savedPolicy;
}

async function checkCustomerCard(page, index) {
  const width = [1440, 390, 320][index];
  stage = 'customer-card-search-' + width;
  const link = (name) => page.getByRole('link', { name, exact: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const withinPage = async () =>
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  const focused = async (locator) =>
    locator.evaluate((node) => node === globalThis.document.activeElement);
  await mkdir(profileEvidence, { recursive: true });
  await page.setViewportSize({ width, height: 900 });
  await page.goto('https://localhost:8443/customers');
  const search = page.getByLabel('Müşteri ara', { exact: true });
  const searchDone = page.waitForResponse((res) => res.url().includes('search=Deniz') && res.ok());
  await search.fill('Deniz');
  await search.press('Enter');
  await searchDone;
  await link('Deniz Yılmaz').click();
  await link('Poliçe ekle').waitFor();
  stage = 'customer-card-phone-' + width;
  const phone = page.locator('.customer-profile-essentials a[href^="tel:"]');
  if (index === 0) {
    await button('Telefon ekle').click();
    await page.getByLabel('Telefon numarası', { exact: true }).fill('05320000000');
    await page.locator('.customer-call-add button[type="submit"]').click();
  }
  await phone.waitFor();
  assert.match(await phone.getAttribute('href'), /5320000000$/);
  await withinPage();
  stage = 'customer-card-summary-' + width;
  const policy = page.locator('.coverage-policies a[href="/policies/demo-policy-0"]');
  await policy.click();
  await link('Müşteri geçmişine dön').click();
  await policy.and(page.locator(':focus')).waitFor();
  stage = 'customer-card-cancel-' + width;
  await link('Poliçe ekle').click();
  await link('Müşteri kartına dön').click();
  await link('Poliçe ekle').and(page.locator(':focus')).waitFor();
  await page.getByRole('list', { name: 'Müşteri geçmişi kayıtları' }).waitFor();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(profileEvidence, 'card-' + width + '.png') });
  stage = 'customer-card-note-' + width;
  await link('Not ekle').click();
  const input = page.getByLabel('Yeni müşteri notu', { exact: true });
  await input.and(page.locator(':focus')).waitFor();
  const note = 'Yerel müşteri notu ' + index;
  await input.fill(note);
  await withinPage();
  await link('Poliçe ekle').click();
  await button('Bu ekranda kal').click();
  assert.equal(await input.inputValue(), note);
  await link('İletişim').click();
  await link('Nota dön').click();
  await input.and(page.locator(':focus')).waitFor();
  assert.equal(await input.inputValue(), note);
  await page.getByRole('list', { name: 'Müşteri geçmişi kayıtları' }).waitFor();
  await page.waitForFunction(() => {
    const form = globalThis.document
      .querySelector('.customer-notes-page form')
      ?.getBoundingClientRect();
    return form && form.top >= 0 && form.bottom <= globalThis.innerHeight;
  });
  await page.screenshot({ path: join(profileEvidence, 'note-' + width + '.png') });
  await button('Notu kaydet').click();
  await page.getByText('Not kaydedildi.', { exact: true }).waitFor();
  await page.getByText(note, { exact: true }).waitFor();
  await page.locator('.customer-notes-page textarea:enabled').waitFor();
  stage = 'customer-card-create-' + width;
  await link('Poliçe ekle').click();
  await page
    .getByRole('form', { name: 'Poliçe sözleşme formu' })
    .getByText('Deniz Yılmaz', { exact: true })
    .waitFor();
  const saved = await saveDemoPolicy(page, 'CARD-DEMO-' + index);
  stage = 'customer-card-return-' + width;
  await link('Müşterinin poliçelerine dön').click();
  const row = page.locator('a[href="/policies/' + saved.id + '"]');
  await row.and(page.locator(':focus')).waitFor();
  await row.getByText('Yeni kaydedildi').waitFor();
  await withinPage();
  await link('Müşteri listesine dön').click();
  await link('Deniz Yılmaz').and(page.locator(':focus')).waitFor();
  assert.equal(await search.inputValue(), 'Deniz');
  assert.ok(await focused(link('Deniz Yılmaz')));
}

async function checkCustomerProfile(page) {
  const nav = page.getByRole('navigation', { name: 'Müşteri bölümleri' });
  const tabs = {
    Geçmiş: 'Müşteri geçmişi',
    İletişim: 'İletişim bilgileri',
    'Poliçeler ve yenilemeler': 'Poliçeler',
    Araçlar: 'Araçlar',
    'Diğer müşteri işlemleri': 'Müşteri işlemleri',
  };
  const edge = (a, b) => {
    if (Math.abs(a - b) > 1) console.error('CUSTOMER_PROFILE_GEOMETRY', stage, a, b);
    assert.ok(Math.abs(a - b) <= 1);
  };
  await mkdir(profileEvidence, { recursive: true });
  for (const width of [1440, 1024, 768, 390, 320]) {
    stage = `profile-overview-${width}`;
    await page.setViewportSize({ width, height: 900 });
    await nav.getByRole('link', { name: 'Geçmiş', exact: true }).click();
    await page
      .getByRole('region', { name: 'Sigorta özeti' })
      .getByText(/yürürlükte poliçe/)
      .waitFor();
    const measure = () =>
      page.locator('.customer-profile').evaluate((profile) => {
        const box = (selector) => profile.querySelector(selector)?.getBoundingClientRect().toJSON();
        return {
          header: box('.customer-profile-top'),
          content: box('.customer-profile-content'),
          history: box('.customer-history'),
          coverage: box('.coverage-summary'),
          essentials: box('.customer-profile-essentials'),
          navigation: box('.customer-profile-nav'),
          maxScroll: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
        };
      });
    const overview = await measure();
    edge(overview.header.left, overview.content.left);
    edge(overview.header.right, overview.content.right);
    edge(overview.content.top - overview.header.bottom, 16);
    assert.ok(overview.essentials.bottom <= overview.navigation.top);
    assert.ok(overview.navigation.bottom <= overview.content.top);
    assert.ok(overview.maxScroll <= 0, `Geçmiş overflows at ${width}px`);
    edge(overview.history.top, overview.content.top);
    edge(overview.history.left, overview.content.left);
    edge(overview.coverage.right, overview.content.right);
    if (overview.content.width >= 940) {
      edge(overview.coverage.top, overview.history.top);
      edge(overview.coverage.left - overview.history.right, 16);
    } else {
      edge(overview.history.right, overview.content.right);
      edge(overview.coverage.left, overview.content.left);
      edge(overview.coverage.top - overview.history.bottom, 16);
    }
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: join(profileEvidence, `overview-${width}.png`),
        fullPage: true,
      });
    for (const [tab, heading] of Object.entries(tabs)) {
      stage = `profile-section-${Object.keys(tabs).indexOf(tab)}-${width}`;
      const link = nav.getByRole('link', { name: tab, exact: true });
      await link.click();
      await nav.locator('a[aria-current="page"]').and(link).waitFor();
      await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
      const section = await measure();
      assert.ok(section.maxScroll <= 0, `${tab} overflows at ${width}px`);
      edge(section.content.left, overview.content.left);
      edge(section.content.right, overview.content.right);
    }
    stage = `profile-offer-history-${width}`;
    assert.equal(await nav.getByRole('link', { name: 'Teklif geçmişi' }).count(), 0);
    await page.getByRole('link', { name: 'Teklif geçmişi', exact: true }).click();
    await page.getByRole('heading', { name: 'Teklif geçmişi', exact: true }).first().waitFor();
    assert.equal(
      await page.getByRole('button', { name: /Yeni teklif|Teklif tutarı gir|Fiyat gir/ }).count(),
      0,
    );
    assert.ok((await measure()).maxScroll <= 0, `Teklif geçmişi overflows at ${width}px`);
    await nav.getByRole('link', { name: 'Geçmiş', exact: true }).click();
    await page.getByRole('link', { name: 'Not ekle', exact: true }).click();
    await page.getByRole('heading', { name: 'Müşteri Notları', exact: true }).waitFor();
    await page.goBack();
    await nav
      .locator('a[aria-current="page"]')
      .and(nav.getByRole('link', { name: 'Geçmiş', exact: true }))
      .waitFor();
    await nav.getByRole('link', { name: 'İletişim' }).click();
    stage = `profile-dialog-${width}`;
    const trigger = page.getByRole('button', { name: 'Düzenle', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'İletişim bilgilerini düzenle' });
    const panel = await dialog.boundingBox();
    assert.ok(panel);
    edge(panel.width, width < 520 ? width : 480);
    edge(panel.x + panel.width, width);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((button) => globalThis.document.activeElement === button));
    await trigger.click();
    await dialog.getByLabel('E-posta', { exact: true }).fill('taslak@demo.invalid');
    await page.keyboard.press('Escape');
    assert.equal(await dialog.getByLabel('E-posta').inputValue(), 'taslak@demo.invalid');
    if (width === 1440 || width === 390)
      await page.screenshot({ path: join(profileEvidence, `contact-panel-${width}.png`) });
    await dialog.getByRole('button', { name: 'Vazgeç' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  stage = 'profile-vehicle';
  await nav.getByRole('link', { name: 'Araçlar' }).click();
  await page.getByRole('button', { name: 'Araç ekle', exact: true }).click();
  const vehicle = page.getByRole('dialog', { name: 'Araç ekle' });
  await vehicle.getByLabel('Plaka', { exact: true }).fill('34 TST 21');
  await vehicle.getByRole('button', { name: 'Aracı kaydet' }).click();
  await page.getByText('Araç bilgisi kaydedildi ve güncel kayıt doğrulandı.').waitFor();
  await page.getByRole('button', { name: '34 TST 21 aracını düzenle' }).click();
  const editVehicle = page.getByRole('dialog', { name: 'Aracı düzenle' });
  assert.equal(await editVehicle.getByLabel('Plaka', { exact: true }).inputValue(), '34 TST 21');
  await editVehicle.getByRole('button', { name: 'Vazgeç' }).click();

  stage = 'profile-insurer-number';
  await nav.getByRole('link', { name: 'Geçmiş', exact: true }).click();
  await page.getByRole('button', { name: 'Müşteri numarası ekle / düzelt' }).click();
  const insurerNumber = page.getByRole('dialog', { name: 'Müşteri numarası ekle veya düzelt' });
  await insurerNumber
    .getByLabel('Sigorta şirketi (zorunlu)')
    .selectOption({ label: 'Anadolu Sigorta' });
  await insurerNumber.getByLabel('Şirket müşteri no (zorunlu)').fill('00421');
  await insurerNumber.getByRole('button', { name: 'Numarayı kaydet' }).click();
  await insurerNumber.waitFor({ state: 'hidden' });
  await page.getByText('00421', { exact: true }).waitFor();

  stage = 'profile-management';
  await page.getByRole('link', { name: 'Diğer müşteri işlemleri' }).click();
  const management = page.getByRole('button', { name: 'Kaynak müşteri numaraları' });
  await management.click();
  const managementDialog = page.getByRole('dialog', { name: 'Kaynak müşteri numaraları' });
  await managementDialog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await managementDialog.waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Müşteri kartına dön' }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.info(
    'CUSTOMER_PROFILE_LAYOUT PASS: 30 section checks at 1440/1024/768/390/320; geometry, history, dialog dimensions, focus, draft, vehicle, insurer number and management.',
  );
}

try {
  await mkdir('node_modules/.cache', { recursive: true });
  directory = await mkdtemp(resolve('node_modules/.cache/frontend-smoke-'));
  const bundle = join(directory, 'application.mjs');
  await build({
    entryPoints: ['scripts/demo/application.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    logLevel: 'silent',
  });
  const application = await import(pathToFileURL(bundle).href);
  demo = await application.openDemo(passwords, {
    companyRegistrationActors: application.DEMO_USERS.map(({ id }) => id),
  });
  if (deliveryOnly)
    await demo.db
      .prepare(
        "DELETE FROM membership_permissions WHERE membership_id='demo-member-ayse' AND permission_code NOT IN ('customer.read','policy.read','renewal.read','task.read','interaction.read')",
      )
      .run();
  if (scaleOnly) await seedLargePortfolio();
  if (renewalAnalysisOnly) {
    await demo.db.batch([
      demo.db.prepare(
        "INSERT INTO loss_reasons(id,agency_id,code,name) VALUES('demo-analysis-loss','demo-agency','ANALYSIS_EXAMPLE','Başka bir şirket tercih edildi')",
      ),
      demo.db.prepare(`UPDATE renewal_opportunities SET state='LOST',
        closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        closed_by_membership_id=(SELECT id FROM agency_memberships WHERE agency_id='demo-agency' AND type='OWNER' LIMIT 1),
        loss_reason_id='demo-analysis-loss',version=version+1 WHERE expiring_policy_id='demo-policy-0'`),
      demo.db
        .prepare(`INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
        payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
        gross_premium_minor,currency)
        SELECT 'demo-analysis-old',agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
          assignee_membership_id,'DEMO-PRIOR','DEMOPRIOR',date(start_date,'-1 year'),date(end_date,'-1 year'),
          gross_premium_minor,currency FROM policies WHERE id='demo-policy-0'`),
      demo.db.prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id)
        VALUES('demo-analysis-prior','demo-agency','demo-analysis-old')`),
      demo.db
        .prepare(`INSERT INTO operation_receipts(id,agency_id,actor_user_id,actor_membership_id,
        action,idempotency_key,payload_fingerprint,status)
        SELECT 'demo-analysis-receipt',agency_id,user_id,id,'demo.analysis','demo-prior','demo-analysis','COMPLETED'
          FROM agency_memberships WHERE agency_id='demo-agency' AND type='OWNER' LIMIT 1`),
      demo.db.prepare(`INSERT INTO renewal_policy_links(id,agency_id,renewal_id,new_policy_id,
        allocated_new_premium_minor,currency,allocation_operation_id,created_by_membership_id)
        SELECT 'demo-analysis-link',p.agency_id,'demo-analysis-prior',p.id,p.gross_premium_minor,p.currency,
          a.id,a.actor_membership_id FROM policies p,operation_receipts a
          WHERE p.id='demo-policy-0' AND a.id='demo-analysis-receipt'`),
      demo.db.prepare(`UPDATE renewal_opportunities SET state='WON',
        closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 year'),
        closed_by_membership_id=(SELECT actor_membership_id FROM operation_receipts WHERE id='demo-analysis-receipt'),
        version=version+1 WHERE id='demo-analysis-prior'`),
      demo.db
        .prepare(`INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
        payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
        gross_premium_minor,currency)
        SELECT 'demo-recover-old',agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
          assignee_membership_id,'DEMO-REC-OLD','DEMORECOLD',date(start_date,'-1 year'),date(end_date,'-1 year'),
          gross_premium_minor,currency FROM policies WHERE id='demo-policy-1'`),
      demo.db
        .prepare(`INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
        payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
        gross_premium_minor,currency)
        SELECT 'demo-recover-new',agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,
          assignee_membership_id,'DEMO-REC-NEW','DEMORECNEW',date('now','+3 hours'),date('now','+3 hours','+1 year'),
          gross_premium_minor,currency FROM policies WHERE id='demo-policy-1'`),
      demo.db
        .prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,
        closed_by_membership_id,loss_reason_id)
        SELECT 'demo-recover-loss',agency_id,'demo-recover-old','LOST',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 year','-3 days'),
          actor_membership_id,'demo-analysis-loss' FROM operation_receipts WHERE id='demo-analysis-receipt'`),
      demo.db
        .prepare(`INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
        SELECT 'unrecovered-'||id,agency_id,type,'Örnek Takip '||id,'Örnek','Takip',assignee_membership_id
        FROM customers WHERE id IN ('demo-customer-2','demo-customer-3','demo-customer-4','demo-customer-5',
          'demo-customer-6','demo-customer-7','demo-customer-8','demo-customer-9','demo-customer-0')`),
      demo.db
        .prepare(`INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,
        payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,
        gross_premium_minor,currency)
        SELECT 'unrecovered-'||id,agency_id,'unrecovered-'||customer_id,insurer_id,product_id,branch_id,payment_method_id,
          assignee_membership_id,'PRE-'||policy_number,'PRE'||normalized_policy_number,
          date(start_date,'-1 year'),date(end_date,'-1 year'),gross_premium_minor,currency
        FROM policies WHERE id IN ('demo-policy-2','demo-policy-3','demo-policy-4','demo-policy-5','demo-policy-6',
          'demo-policy-7','demo-policy-8','demo-policy-9','demo-policy-0')`),
      demo.db
        .prepare(`INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,state,closed_at,
        closed_by_membership_id,loss_reason_id)
        SELECT 'loss-'||p.id,p.agency_id,p.id,'LOST',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 year','-3 days'),
          a.actor_membership_id,'demo-analysis-loss' FROM policies p,operation_receipts a
        WHERE p.id LIKE 'unrecovered-demo-policy-%' AND a.id='demo-analysis-receipt'`),
    ]);
  }
  if (recoveryOpenOnly) {
    await demo.db
      .prepare(
        `INSERT INTO tasks(id,agency_id,customer_id,policy_id,kind,title,due_at,assignee_membership_id,actor_kind)
      SELECT 'analysis-shared-task-'||substr(id,-1),agency_id,customer_id,id,'GENERAL','Geri kazanım takibi',
        strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'),'demo-member-owner','SYSTEM'
      FROM policies WHERE id IN ('unrecovered-demo-policy-2','unrecovered-demo-policy-3','unrecovered-demo-policy-4')`,
      )
      .run();
  }
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  // Windows uses installed Edge; other platforms can install Chromium through Playwright.
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  });
  let raceOwnerSession;
  const loginOrder = nextCycleOnly ? [1, 2, 0] : [...application.DEMO_USERS.keys()];
  for (const index of loginOrder) {
    const user = application.DEMO_USERS[index];
    if (recoveryOpenOnly && index !== 1 && !(recoveryConflictOnly && index === 0)) continue;
    stage = `login-${index}`;
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 1000 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const failures = [];
    page.on('pageerror', () => failures.push('runtime'));
    page.on('console', (message) => {
      if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text()))
        failures.push('csp');
    });
    await page.goto('https://localhost:8443/');
    await page.getByLabel('E-posta', { exact: true }).fill(user.email);
    await page.getByLabel('Şifre', { exact: true }).fill(passwords[index]);
    await page.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
    await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Muhasebe', exact: true }).count(), 0);
    if (sharedWorkOnly) {
      stage = 'shared-work-' + index;
      await checkSharedWork(page, index, demo.db);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (deliveryOnly) {
      await checkDelivery(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (scaleOnly) {
      await verifyLargePortfolio(page, index);
      await checkVehicleReview(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (cardOnly) {
      await checkCustomerCard(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (nextCycleOnly) {
      if (index === 1) {
        await checkNextCycle(page);
        await seedPortfolio(page);
      } else await checkPortfolio(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (renewalAnalysisOnly) {
      if (recoveryConflictOnly && index === 0) {
        raceOwnerSession = { page, context, failures };
        continue;
      }
      if (recoveryOpenOnly) await checkRecoveryTaskLink(page, raceOwnerSession?.page);
      else await checkRenewalAnalysis(page, index);
      if (raceOwnerSession) {
        assert.deepEqual(raceOwnerSession.failures, []);
        await raceOwnerSession.context.close();
      }
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (demographicsOnly) {
      await checkCustomerDemographics(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    await page.goto('https://localhost:8443/finance?view=OPEN');
    await page
      .getByRole('heading', {
        name: index === 0 ? 'Tahsilatlar' : 'Erişim izni gerekli',
        exact: true,
      })
      .waitFor();
    await page.goto('https://localhost:8443/renewals');
    await page.waitForURL('https://localhost:8443/renewals');
    await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    if (profileOnly) {
      await page.goto('https://localhost:8443/customers/demo-customer-0');
      await checkCustomerProfile(page);
      assert.deepEqual(failures, []);
      await context.close();
      break;
    }
    if (queueOnly) {
      await checkFollowupQueue(page, index === 0);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    if (offerOnly) {
      await checkCustomerOfferContext(page, index);
      assert.deepEqual(failures, []);
      await context.close();
      continue;
    }
    stage = `responsive-${index}`;
    assert.equal(
      await page
        .locator('.app-sidebar')
        .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      218,
    );
    await page.getByRole('button', { name: 'Menüyü daralt', exact: true }).click();
    assert.equal(
      await page
        .locator('.app-sidebar')
        .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      72,
    );
    await page.getByRole('button', { name: 'Menüyü genişlet', exact: true }).click();
    for (const width of [768, 360]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.getByRole('navigation', { name: 'Ana menü' }).isVisible(), false);
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
      await page.getByRole('button', { name: 'Menüyü aç', exact: true }).click();
      assert.equal(await page.getByRole('navigation', { name: 'Ana menü' }).isVisible(), true);
      assert.equal(await page.getByRole('link', { name: 'Muhasebe', exact: true }).count(), 0);
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('navigation', { name: 'Ana menü' }).isVisible(), false);
      await page.screenshot({ path: join(directory, `overview-${index}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    stage = `operations-readiness-${index}`;
    if (index === 0) {
      await page.getByRole('link', { name: 'Acente Ayarları', exact: true }).click();
    } else {
      // Members without agency.settings.manage do not get the menu item; a direct link is read-only.
      assert.equal(
        await page.getByRole('link', { name: 'Acente Ayarları', exact: true }).count(),
        0,
      );
      await page.goto('https://localhost:8443/agency-settings');
    }
    await page.getByRole('heading', { name: 'Acente Ayarları', exact: true, level: 1 }).waitFor();
    if (index !== 0)
      assert.equal(
        await page.getByRole('button', { name: 'Ayarları Kaydet', exact: true }).count(),
        0,
      );
    const readiness = page.getByRole('link', { name: 'Sistem Durumu', exact: true });
    if (index === 0) {
      const result = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/ops/readiness',
      );
      await readiness.click();
      const response = await result;
      assert.equal(response.status(), 503);
      assert.ok(response.headers()['cache-control'].includes('no-store'));
      const checks = page.getByRole('list', { name: 'İşletim kontrolleri' });
      await checks.getByText('Günlük yedek', { exact: true }).waitFor();
      await checks.getByText('Belge işleri', { exact: true }).waitFor();
      await page.getByText('Belge ayarları', { exact: true }).click();
      await page
        .locator('dt + dd', { hasText: /^Kapalı$/ })
        .first()
        .waitFor();
    } else {
      assert.equal(await readiness.count(), 0);
      await page.goto('https://localhost:8443/ops/readiness');
      await page.getByRole('heading', { name: 'Erişim izni gerekli', exact: true }).waitFor();
    }
    stage = `compatibility-${index}`;
    await page.getByRole('link', { name: 'Müşteriler', exact: true }).click();
    await page.getByRole('link', { name: 'Yeni Müşteri', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('link', { name: 'Yeni Müşteri', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/customers');
    for (const type of ['INDIVIDUAL', 'COMPANY']) {
      stage = `modern-create-${index}-${type}`;
      await page.goto('https://localhost:8443/customers/new');
      await page.reload();
      await page.getByLabel('Müşteri türü', { exact: true }).selectOption(type);
      const name = type === 'INDIVIDUAL' ? `Sentetik Deneme${index}` : `Sentetik Şirket${index}`;
      if (type === 'INDIVIDUAL') {
        await page.getByLabel('Ad', { exact: true }).fill('Sentetik');
        await page.getByLabel('Soyad', { exact: true }).fill(`Deneme${index}`);
      } else {
        await page.getByLabel('Şirket unvanı', { exact: true }).fill(name);
        await page.getByLabel('Vergi no (zorunlu)', { exact: true }).fill(`900000000${index}`);
      }
      assert.equal(await page.getByLabel('Sigorta şirketi', { exact: true }).count(), 0);
      for (const width of [1440, 768, 360]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
          true,
        );
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      const lostReply = index === 0 && type === 'INDIVIDUAL';
      const writes = [];
      if (lostReply)
        await page.route('**/api/customers', async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          writes.push({
            body: route.request().postData(),
            key: route.request().headers()['idempotency-key'],
          });
          if (writes.length === 1) {
            const committed = await route.fetch();
            assert.equal(committed.status(), 201);
            await route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: JSON.stringify({ success: false }),
            });
          } else await route.continue();
        });
      await page.getByRole('button', { name: 'Müşteriyi kaydet', exact: true }).click();
      if (lostReply) {
        await page
          .getByRole('button', { name: 'Aynı kaydı güvenle yeniden dene', exact: true })
          .click();
      }
      await page.getByRole('heading', { name, exact: true }).waitFor();
      if (lostReply) {
        assert.equal(writes.length, 2);
        assert.deepEqual(writes[0], writes[1]);
        await page.unroute('**/api/customers');
      }
      const profilePath = new URL(page.url()).pathname;
      assert.equal(await page.locator('.legacy-workspace').count(), 0);
      stage = `modern-contact-${index}-${type}`;
      await page.getByRole('link', { name: 'İletişim', exact: true }).click();
      await page.getByRole('button', { name: 'Düzenle', exact: true }).click();
      const contactForm = page.getByRole('region', { name: 'İletişim bilgilerini düzenleme' });
      const email = `updated-${index}-${type.toLowerCase()}@demo.invalid`;
      await contactForm.getByLabel('E-posta', { exact: true }).fill(email);
      if (lostReply) {
        // A real independent API update advances CAS while the inline draft stays open.
        assert.equal(
          await page.evaluate(async (path) => {
            const current = await (await globalThis.fetch('/api' + path)).json();
            const csrf = await (await globalThis.fetch('/api/csrf-token')).json();
            return (
              await globalThis.fetch('/api' + path, {
                method: 'PATCH',
                headers: {
                  'Content-Type': 'application/json',
                  'X-CSRF-Token': csrf.data.token,
                  'Idempotency-Key': globalThis.crypto.randomUUID(),
                },
                body: JSON.stringify({
                  expectedVersion: current.data.version,
                  address: 'Başka oturumun adresi',
                }),
              })
            ).status;
          }, profilePath),
          200,
        );
      }
      await page.getByRole('button', { name: 'İletişim bilgilerini kaydet', exact: true }).click();
      if (lostReply) {
        await page.getByRole('button', { name: 'Güncel bilgileri yükle', exact: true }).click();
        await page.getByText('Başka oturumun adresi', { exact: true }).waitFor();
        assert.equal(await contactForm.getByLabel('E-posta', { exact: true }).inputValue(), email);
        await page
          .getByRole('button', { name: 'Karşılaştırdım, iletişim bilgilerini kaydet', exact: true })
          .click();
      }
      await page.getByText('İletişim bilgileri kaydedildi.', { exact: true }).waitFor();
      await page.reload();
      await page.getByText(email, { exact: true }).first().waitFor();
      if (type === 'COMPANY') {
        stage = `company-contacts-${index}`;
        console.info('SMOKE_STAGE', stage);
        const section = page.getByRole('region', {
          name: 'İrtibat kişileri',
          exact: true,
        });
        await section.getByRole('heading', { name: 'İrtibat kişileri', exact: true }).waitFor();
        let attempts = 0;
        const contactWrites = [];
        if (index === 0)
          await page.route('**/api/customers/*/contacts', async (route) => {
            if (route.request().method() !== 'POST') return route.continue();
            contactWrites.push({
              body: route.request().postData(),
              key: route.request().headers()['idempotency-key'],
            });
            if (++attempts === 1) {
              const committed = await route.fetch();
              assert.equal(committed.status(), 201);
              return route.fulfill({
                status: 503,
                contentType: 'application/json',
                body: JSON.stringify({ success: false }),
              });
            }
            return route.continue();
          });
        for (const firstName of ['Birinci', 'İkinci']) {
          await section.getByRole('button', { name: 'Kişi ekle', exact: true }).click();
          await section.getByLabel('Ad', { exact: true }).fill(firstName);
          await section.getByLabel('Soyad', { exact: true }).fill('Yetkili');
          if (firstName === 'Birinci')
            await section.getByLabel('Ana irtibat kişisi yap', { exact: true }).check();
          for (const width of [1440, 768, 360]) {
            await page.setViewportSize({ width, height: 900 });
            assert.equal(
              await page.evaluate(
                () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
              ),
              true,
            );
          }
          await section.getByRole('button', { name: 'Kişiyi kaydet', exact: true }).click();
          if (index === 0 && firstName === 'Birinci') {
            await section
              .getByRole('button', { name: 'Aynı işlemi yeniden dene', exact: true })
              .waitFor();
            assert.equal(await section.getByLabel('Ad', { exact: true }).isDisabled(), true);
            await section
              .getByRole('button', { name: 'Aynı işlemi yeniden dene', exact: true })
              .click();
          }
          await section.getByText('İrtibat kişisi eklendi.', { exact: true }).waitFor();
          if (index === 0 && firstName === 'Birinci') {
            assert.deepEqual(contactWrites[0], contactWrites[1]);
            await page.unroute('**/api/customers/*/contacts');
          }
        }
        const second = section.getByRole('region', { name: 'İkinci Yetkili', exact: true });
        await second.getByRole('button', { name: 'İrtibat kişisini düzenle', exact: true }).click();
        await section.getByLabel('E-posta', { exact: true }).fill('contact@demo.invalid');
        if (index === 0) {
          assert.equal(
            await page.evaluate(async (path) => {
              const current = await (await globalThis.fetch('/api' + path)).json();
              const target = current.data.contacts.find(
                (contact) => contact.firstName === 'İkinci',
              );
              const csrf = await (await globalThis.fetch('/api/csrf-token')).json();
              return (
                await globalThis.fetch('/api' + path + '/contacts/' + target.id, {
                  method: 'PATCH',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrf.data.token,
                    'Idempotency-Key': globalThis.crypto.randomUUID(),
                  },
                  body: JSON.stringify({
                    expectedVersion: target.version,
                    role: 'Başka oturumun görevi',
                  }),
                })
              ).status;
            }, profilePath),
            200,
          );
        }
        await section.getByRole('button', { name: 'Değişiklikleri kaydet', exact: true }).click();
        if (index === 0) {
          await section
            .getByRole('button', { name: 'Güncel irtibat listesini yükle', exact: true })
            .click();
          await second.getByText('Başka oturumun görevi', { exact: true }).waitFor();
          assert.equal(
            await section.getByLabel('E-posta', { exact: true }).inputValue(),
            'contact@demo.invalid',
          );
          await section
            .getByRole('button', { name: 'Karşılaştırdım, değişiklikleri kaydet', exact: true })
            .click();
        }
        await section.getByText('İrtibat bilgileri güncellendi.', { exact: true }).waitFor();
        await second.getByRole('button', { name: 'İrtibat kişisini düzenle', exact: true }).click();
        await section.getByRole('button', { name: 'Ana irtibat yap', exact: true }).click();
        await section.getByRole('button', { name: 'Ana irtibatı değiştir', exact: true }).click();
        await section.getByText('Ana irtibat kişisi değiştirildi.', { exact: true }).waitFor();
        await second.getByText('Ana irtibat', { exact: true }).waitFor();
        await second.getByRole('button', { name: 'İrtibat kişisini düzenle', exact: true }).click();
        await section.getByRole('button', { name: 'Pasifleştir', exact: true }).click();
        await section.getByRole('button', { name: 'Pasifleştirmeyi onayla', exact: true }).click();
        await section.getByText('İrtibat kişisi pasifleştirildi.', { exact: true }).waitFor();
        await second.getByText('Pasif', { exact: true }).waitFor();
        await second.getByRole('button', { name: 'İrtibat kişisini düzenle', exact: true }).click();
        assert.equal(
          await section.getByRole('button', { name: 'Ana irtibat yap', exact: true }).count(),
          0,
        );
        await section.getByRole('button', { name: 'Vazgeç', exact: true }).click();
        assert.equal(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
          true,
        );
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.reload();
        await page
          .getByRole('region', { name: 'İkinci Yetkili', exact: true })
          .getByText('Pasif', { exact: true })
          .waitFor();
      }
      if (index === 0 && type === 'COMPANY') {
        stage = 'modern-record-management';
        await page.getByRole('link', { name: 'Diğer müşteri işlemleri', exact: true }).click();
        await page.getByRole('heading', { name: 'Müşteri işlemleri', exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: /arşiv/i }).count(), 0);
        assert.equal(await page.getByRole('heading', { name: 'Arşiv', exact: true }).count(), 0);
        const customerPath = new URL(page.url()).pathname.split('/advanced')[0];
        const retired = await page.evaluate(async (path) => {
          const response = await globalThis.fetch(path + '/archive', { method: 'POST' });
          return { status: response.status, code: (await response.json()).error?.code };
        }, '/api' + customerPath);
        assert.deepEqual(retired, { status: 410, code: 'ARCHIVE_REMOVED' });
        const historicalId = customerPath.split('/').at(-1);
        await demo.db
          .prepare(
            "UPDATE customers SET archived_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), archived_by_membership_id='demo-member-owner', archive_reason_code='HISTORICAL_RECORD', version=version+1 WHERE id=?",
          )
          .bind(historicalId)
          .run();
        await page.reload();
        await page.getByText('İşleme kapalı', { exact: false }).first().waitFor();
        await page.getByRole('link', { name: 'Müşteri kartına dön', exact: true }).click();
        await page.getByRole('link', { name: 'İletişim', exact: true }).click();
        stage = 'modern-archive-denial';
        await page
          .getByText('Bu müşterinin iletişim bilgileri yalnız görüntülenebilir.', { exact: true })
          .waitFor();
        assert.equal(await page.getByRole('button', { name: 'Düzenle', exact: true }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Kişi ekle', exact: true }).count(), 0);
        await page
          .getByRole('region', { name: 'İkinci Yetkili', exact: true })
          .getByText('Pasif', { exact: true })
          .waitFor();
      }
      await page.getByRole('link', { name: 'Müşteri listesine dön', exact: true }).click();
    }
    stage = `compatibility-${index}`;
    await page.getByRole('link', { name: 'Deniz Yılmaz', exact: true }).click();
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    stage = `compatibility-${index}-canonical-profile`;
    assert.equal(new URL(page.url()).pathname, '/customers/demo-customer-0');
    assert.equal(await page.locator('.legacy-workspace').count(), 0);
    await page.reload();
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    if (index === 0) {
      stage = 'profile-layout-matrix';
      await checkCustomerProfile(page);
    }
    stage = `compatibility-${index}-notes`;
    await page.getByRole('link', { name: 'Not ekle', exact: true }).click();
    const history = page.getByRole('list', { name: 'Müşteri geçmişi kayıtları' });
    await history.getByText('Ahmet', { exact: true }).first().waitFor();
    await history.getByText('Ayşe', { exact: true }).first().waitFor();
    await page
      .getByLabel('Yeni müşteri notu', { exact: true })
      .fill(`Yerel profil denemesi ${index}`);
    await page.getByRole('button', { name: 'Notu kaydet', exact: true }).click();
    const savedNote = history
      .getByRole('listitem')
      .filter({ has: page.getByText(`Yerel profil denemesi ${index}`, { exact: true }) });
    await savedNote.getByText(user.name, { exact: true }).waitFor();
    await page.getByText('Not kaydedildi.', { exact: true }).waitFor();
    for (const width of [768, 360]) {
      stage = `compatibility-${index}-profile-${width}`;
      await page.setViewportSize({ width, height: 900 });
      if (new URL(page.url()).searchParams.get('section') !== 'notes')
        await page.getByRole('link', { name: 'Not ekle', exact: true }).click();
      await savedNote.waitFor();
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
      await page.getByRole('link', { name: 'Müşteri listesine dön', exact: true }).click();
      await page.waitForURL('**/customers');
      const customerLink = page.getByRole('link', { name: 'Deniz Yılmaz', exact: true });
      try {
        await customerLink.waitFor();
      } catch (error) {
        console.error(
          'SMOKE_PROFILE_RETURN',
          await customerLink.count(),
          await page.getByRole('heading', { name: 'Müşteriler', exact: true }).count(),
          await page.getByRole('alert').count(),
        );
        throw error;
      }
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
      await page.getByRole('link', { name: 'Deniz Yılmaz', exact: true }).click();
      await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
      await page.goBack();
      await page.getByRole('link', { name: 'Deniz Yılmaz', exact: true }).waitFor();
      await page.goForward();
      await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    stage = `compatibility-${index}-policy-handoff`;
    await page.getByRole('link', { name: 'Poliçeler ve yenilemeler', exact: true }).click();
    await page.getByRole('heading', { name: 'Poliçeler', exact: true }).waitFor();
    const policyNumberLinks = page.getByRole('link', { name: /\bDEMO-0\b/ });
    await policyNumberLinks.and(page.locator('a[href^="/renewals/"]')).waitFor();
    await policyNumberLinks.and(page.locator('a[href="/policies/demo-policy-0"]')).click();
    await page.getByRole('heading', { name: 'DEMO-0', exact: true }).waitFor();
    await page.goBack();
    await page.getByRole('heading', { name: 'Poliçeler', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Diğer müşteri işlemleri', exact: true }).click();
    await page.getByRole('heading', { name: 'Müşteri işlemleri', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Müşteri kartına dön', exact: true }).click();
    await page.getByRole('link', { name: 'Poliçeler ve yenilemeler', exact: true }).click();
    await page.getByRole('link', { name: 'Poliçe ekle', exact: true }).click();
    await page.waitForURL('**/policies/new?customerId=demo-customer-0');
    await page.getByRole('heading', { name: 'Yeni poliçe', exact: true }).waitFor();
    stage = `modern-policies-${index}`;
    console.info('SMOKE_STAGE', stage);
    await page
      .getByRole('form', { name: 'Poliçe sözleşme formu' })
      .getByText('Deniz Yılmaz', { exact: true })
      .waitFor();
    const policyNumber = `MODERN-POL-${index}`;
    const savedPolicy = await saveDemoPolicy(page, policyNumber);
    await page.goto('https://localhost:8443/policies');
    await page.getByRole('heading', { name: 'Poliçeler', exact: true }).waitFor();
    await page.getByRole('searchbox', { name: 'Poliçe ara', exact: true }).fill(policyNumber);
    await page.locator('.policy-advanced-filters summary').click();
    await page.getByLabel('Eşleştirme', { exact: true }).selectOption('exact');
    await page.getByRole('button', { name: 'Filtreleri uygula', exact: true }).click();
    await page.getByRole('link', { name: policyNumber, exact: true }).waitFor();
    for (const width of [1440, 768, 360]) {
      stage = `modern-policies-responsive-${index}-${width}`;
      await page.setViewportSize({ width, height: 900 });
      const expectedDisplay = width === 1440 ? 'table-row' : 'grid';
      const rowSelector = '.policy-directory-table tbody tr:last-child';
      try {
        await page.waitForFunction(
          ({ width, expectedDisplay, rowSelector }) => {
            const row = globalThis.document.querySelector(rowSelector);
            return (
              globalThis.innerWidth === width &&
              row &&
              globalThis.getComputedStyle(row).display === expectedDisplay
            );
          },
          { width, expectedDisplay, rowSelector },
        );
      } catch (error) {
        const layout = await page.locator(rowSelector).evaluate((row) => ({
          width: globalThis.innerWidth,
          display: globalThis.getComputedStyle(row).display,
        }));
        console.error('POLICY_LIST_LAYOUT', layout.width, layout.display, expectedDisplay);
        throw error;
      }
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
    }
    stage = `modern-policies-${index}`;
    await page.getByRole('link', { name: policyNumber, exact: true }).click();
    await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Alacak ve tahsilatlar' }).count(), 0);
    // The claims shortcut follows claim.read; the default staff template does not include it.
    assert.equal(
      await page.getByRole('link', { name: 'Hasar dosyaları', exact: true }).count(),
      index === 0 ? 1 : 0,
    );
    await page.reload();
    await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
    await page.getByText('1.234,56 ₺', { exact: true }).waitFor();
    for (const width of [1440, 768, 360]) {
      await page.setViewportSize({ width, height: 900 });
      for (const name of [
        'Sigortalılar ve lehtarlar',
        'Zeyiller (poliçe değişiklikleri)',
        'Harici kayıt numaraları',
      ]) {
        if (name === 'Sigortalılar ve lehtarlar') {
          await page.getByText('Diğer işlemler', { exact: true }).click();
          if (!(await page.getByRole('link', { name, exact: true }).isVisible()))
            await page.getByText('Eski kayıtlar', { exact: true }).click();
        }
        await page.getByRole('link', { name, exact: true }).click();
        await page.getByRole('heading', { name, exact: true }).waitFor();
        await page.getByText('Bu bölümde kayıt bulunmuyor.', { exact: true }).waitFor();
        assert.equal(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
          true,
        );
      }
      await page.getByRole('link', { name: 'Poliçe bilgileri', exact: true }).click();
      await page.getByRole('link', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    }
    await page.getByRole('link', { name: 'Deniz Yılmaz', exact: true }).click();
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    await page.goBack();
    await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
    await page.goForward();
    await page.getByRole('heading', { name: 'Deniz Yılmaz', exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('link', { name: 'Yenilemeler', exact: true }).click();
    await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Takip listesi' }).count(), 0);
    assert.equal(await page.getByText('İş yükü özeti', { exact: true }).count(), 0);
    const work = await page.evaluate(async () =>
      (await globalThis.fetch('/api/tasks/today')).json(),
    );
    assert.equal(work.data.items.length, index === 0 ? 10 : 5);
    if (index > 0) {
      assert.equal(new Set(work.data.items.map((item) => item.assigneeMembershipId)).size, 1);
      assert.equal(
        work.data.items[0].assigneeMembershipId,
        index === 1 ? 'demo-member-ahmet' : 'demo-member-ayse',
      );
      assert.equal(
        await page.getByRole('link', { name: 'Personel ve İzinler', exact: true }).count(),
        0,
      );
      await page.goto('https://localhost:8443/personnel');
      await page.getByRole('heading', { name: 'Erişim izni gerekli', exact: true }).waitFor();
      assert.equal(
        await page.evaluate(async () => (await globalThis.fetch('/api/personnel')).status),
        403,
      );
      assert.equal(
        await page.evaluate(
          async () => (await globalThis.fetch('/api/tasks/statistics?view=team')).status,
        ),
        403,
      );
    } else {
      await page.getByRole('link', { name: 'Personel ve İzinler', exact: true }).click();
      await page.getByRole('button', { name: 'Personel oluştur', exact: true }).waitFor();
      await page.getByRole('link', { name: 'Acente Ayarları', exact: true }).click();
      await page.getByRole('heading', { name: 'Acente Ayarları', exact: true }).first().waitFor();
    }
    if (index === 0) await page.getByRole('link', { name: 'Kataloglar', exact: true }).click();
    else {
      assert.equal(await page.getByRole('link', { name: 'Kataloglar', exact: true }).count(), 0);
      await page.goto('https://localhost:8443/catalogs');
    }
    await page.getByRole('heading', { name: 'Kataloglar', exact: true }).first().waitFor();
    await page.getByRole('link', { name: 'Yenilemeler', exact: true }).click();
    await page.goBack();
    assert.equal(new URL(page.url()).pathname, '/catalogs');
    await page.goForward();
    assert.equal(new URL(page.url()).pathname, '/renewals');
    await checkCustomerOfferContext(page, index);
    stage = `session-end-${index}`;
    if (index === 2) {
      await page.goto('https://localhost:8443/policies/' + savedPolicy.id);
      await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
      // Revoke the real live session, then exercise the existing 401 event path.
      await demo.db
        .prepare(
          'UPDATE local_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        )
        .bind(Math.floor(Date.now() / 1000), 'demo-user-' + user.id)
        .run();
      await page.getByText('Diğer işlemler', { exact: true }).click();
      await page.getByText('Eski kayıtlar', { exact: true }).click();
      await page.getByRole('link', { name: 'Sigortalılar ve lehtarlar', exact: true }).click();
    } else {
      await page.getByRole('button', { name: 'Hesap menüsü', exact: true }).click();
      await page.getByText('Çıkış Yap', { exact: true }).click();
    }
    await page.getByRole('button', { name: 'Giriş Yap', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: policyNumber, exact: true }).count(), 0);
    await page.goto('https://localhost:8443/customers');
    await page.getByRole('button', { name: 'Giriş Yap', exact: true }).waitFor();
    assert.equal(failures.length, 0);
    await context.close();
  }
  if (sharedWorkOnly)
    console.info(
      'SHARED_WORK PASS: common case, inactive originator, mobile issue form, one successor.',
    );
  else if (scaleOnly)
    console.info(
      'PORTFOLIO_UI PASS: 15k policies, search, vehicle correction, focus and pagination.',
    );
  else if (nextCycleOnly)
    console.info(
      'NEXT_CYCLE_BROWSER PASS: two employees and owner, shared portfolio, profile, offer and phone, 320/390/768/1024/1440 px.',
    );
  else if (recoveryTimeConflict)
    console.info(
      'RECOVERY_RESCHEDULE_CONFLICT_BROWSER PASS: one write and the retained draft at 1440, 390 and 320 px.',
    );
  else if (recoveryCancellationFirst)
    console.info(
      'RECOVERY_CANCEL_FIRST_BROWSER PASS: cancellation 200, completion 409, both return to the cancelled row.',
    );
  else if (recoveryConflictOnly)
    console.info(
      'RECOVERY_CONFLICT_BROWSER PASS: one 200, one 409, both return to the same report and customer row.',
    );
  else if (recoveryOpenOnly)
    console.info(
      'RECOVERY_TASK_LINK_BROWSER PASS: assigned to owner, completed by employee, same report and row at all three widths.',
    );
  else if (renewalAnalysisOnly)
    console.info(
      'RENEWAL_ANALYSIS_BROWSER PASS: three accounts at 1440, 390 and 320 px, customer links and no assignment drawer.',
    );
  else if (queueOnly)
    console.info(
      'FOLLOWUP_QUEUE_BROWSER PASS: owner and two members; 1440, 390 and 320 px; common inbox, retired assignment links, filters, focus and breadcrumbs.',
    );
  else if (offerOnly)
    console.info(
      'CUSTOMER_OFFER_CONTEXT PASS: 1440, 390 and 320 px; saved offer, authorized context and preserved form values.',
    );
  else if (demographicsOnly)
    console.info(
      'CUSTOMER_DEMOGRAPHICS_BROWSER PASS: 1440, 390 and 320 px; create, edit, profile, combined filters and return.',
    );
  else if (cardOnly)
    console.info(
      'CUSTOMER_CARD PASS: owner and two employees, search, phone, coverage, note draft, cancel, save, return and focus.',
    );
  else if (deliveryOnly) console.info('DELIVERY_BROWSER PASS');
  else if (!profileOnly)
    console.info(
      'FRONTEND_BROWSER_SMOKE PASS: 3 real logins; modern customer/company contacts; modern policy list/detail + filters + related reads; 1440/768/360; history/direct refresh/back-forward; policy creation with correct originating customer; private tasks; owner denial; logout/live policy revocation cleanup; CSP/runtime.',
    );
} catch (error) {
  // Never print raw Playwright errors: call arguments can include synthetic secrets.
  const location = error instanceof Error && error.stack?.match(/app-shell\.smoke\.mjs:\d+:\d+/);
  console.error(
    `FRONTEND_BROWSER_SMOKE FAIL at ${stage}${location ? ` (${location[0]})` : ''}. No credentials or raw diagnostics logged.`,
  );
  process.exitCode = 1;
} finally {
  passwords.fill('');
  await browser?.close();
  await server?.close();
  await demo?.dispose();
  await tls?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
}
