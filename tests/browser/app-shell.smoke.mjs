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
const { URL } = globalThis;
let stage = 'setup',
  browser,
  demo,
  tls,
  server,
  directory;
const passwords = Array.from({ length: 3 }, () => randomBytes(24).toString('hex'));
const profileEvidence = resolve('dist/release-audit/customer-profile');
const profileOnly = process.argv.includes('--profile-only');
const queueOnly = process.argv.includes('--queue-only');
const offerOnly = process.argv.includes('--customer-offer-only');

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
  await page.getByLabel('Sigorta şirketi (zorunlu)', { exact: true }).selectOption('demo-insurer');
  await page.getByLabel('Şirket müşteri no (zorunlu)', { exact: true }).fill(`OFFER-${width}`);
  await page.getByRole('button', { name: 'Kaydet ve teklif tutarı gir', exact: true }).click();
  await page.getByRole('heading', { name: 'Yeni teklif', exact: true }).waitFor();
  assert.match(page.url(), /\/customers\/[^/?]+\?section=sales&offer=new$/u);
  await page.getByRole('heading', { name: `Teklif Provası ${width}`, exact: true }).waitFor();
  const offer = page.getByRole('form', { name: 'Teklif kaydı' });
  await offer.getByText('Anadolu Sigorta', { exact: true }).waitFor();
  await offer.getByLabel('Branş', { exact: true }).selectOption('demo-branch');
  const due = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  await offer.getByLabel('Takip zamanı (İstanbul)', { exact: true }).fill(due);
  const amount = offer.getByLabel('Teklif tutarı (TL)');
  await amount.fill('12.500,50');

  stage = `customer-offer-context-${width}`;
  const trigger = offer.getByRole('button', { name: 'Poliçe ve görüşme özeti' });
  await trigger.click();
  const panel = page.getByRole('dialog', { name: 'Poliçe ve görüşme özeti' });
  await panel.getByText('Görüntülenebilen görüşme kaydı yok.', { exact: true }).waitFor();
  await panel.getByText('Görüntülenebilen poliçe kaydı yok.', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => globalThis.document.activeElement?.textContent?.trim() === 'Poliçe ve görüşme özeti',
  );
  assert.equal(await amount.inputValue(), '12.500,50');
  assert.equal(await offer.getByLabel('Takip zamanı (İstanbul)').inputValue(), due);
  assert.equal(await offer.getByLabel('Branş', { exact: true }).inputValue(), 'demo-branch');

  stage = `customer-offer-save-${width}`;
  const createCasePattern = '**/api/customers/*/sales-cases';
  const attempts = [];
  if (index === 0)
    await page.route(createCasePattern, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      attempts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
      if (attempts.length !== 1) return route.continue();
      const committed = await route.fetch();
      assert.equal(committed.status(), 201);
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'TEST_LOST_RESPONSE', message: 'Temsilî bağlantı kesintisi.' },
        }),
      });
    });
  await offer.getByRole('button', { name: 'Tutarı kaydet', exact: true }).click();
  if (index === 0) await offer.getByRole('button', { name: 'Kaydı tekrar kontrol et' }).click();
  await offer.getByText('Teklif tutarı kaydedildi.', { exact: true }).waitFor();
  if (index === 0) {
    assert.deepEqual(attempts, [attempts[0], attempts[0]]);
    await page.unroute(createCasePattern);
  }
  const history = await page.request.get(
    new URL('/api' + new URL(page.url()).pathname + '/history', origin).href,
  );
  assert.equal(history.status(), 200);
  const { data } = await history.json();
  assert.equal(data.items.filter((row) => row.kind === 'PRICE').length, 1);
  assert.equal(data.items.find((row) => row.kind === 'PRICE').amountMinor, 1250050);

  stage = `customer-policy-context-${width}`;
  await page.goto(origin + '/policies/new?customerId=demo-customer-0');
  const policy = page.getByRole('form', { name: 'Poliçe sözleşme formu' });
  const number = policy.getByLabel('Poliçe numarası', { exact: true });
  const premium = policy.getByLabel('Brüt prim', { exact: true });
  await number.fill(`TASLAK-${width}`);
  await premium.fill('9876,54');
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
  await page.setViewportSize({ width: 1440, height: 1000 });
}

async function checkFollowupQueue(page, owner) {
  const target = 'https://localhost:8443/renewals?vade=near';
  for (const width of [1440, 390, 320]) {
    stage = `followup-queue-${owner ? 'owner' : 'member'}-${width}`;
    await page.setViewportSize({ width, height: 900 });
    await page.goto(target);
    const trigger = page.getByRole('button', { name: 'Takip kuyruğu', exact: true });
    await trigger.click();
    const drawer = page.getByRole('dialog', { name: 'Takip kuyruğu', exact: true });
    await drawer.getByRole('search', { name: 'Takip araması' }).waitFor();
    assert.equal(page.url(), target);
    await drawer.locator('.overview-row').first().waitFor();
    const bounds = await drawer.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && Math.abs(bounds.x + bounds.width - width) <= 1);
    assert.equal(
      await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth),
      true,
    );
    if (width === 1440) {
      const customer = await drawer.locator('.overview-row-name strong').first().innerText();
      await drawer.getByRole('searchbox').fill(customer);
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes('/api/tasks/today') &&
            new URL(response.url()).searchParams.get('q') === customer,
        ),
        drawer.getByRole('button', { name: 'Ara', exact: true }).click(),
      ]);
      await drawer
        .getByRole('link', { name: /Görüşmeyi aç|Müşteri yanıtını aç|Teklifleri aç/ })
        .first()
        .click();
      const back = page.getByRole('button', { name: 'Takip kuyruğuna dön', exact: true });
      await back.waitFor();
      await back.click();
      await drawer.waitFor();
      assert.equal(page.url(), target);
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () =>
        globalThis.document.activeElement?.getAttribute('data-list-return-target') ===
        'followup-queue',
    );
    assert.equal(
      await page.getByRole('button', { name: '0–7 gün', exact: true }).getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await page.getByText('İş yükü özeti', { exact: true }).count(), 0);
  }
  await page
    .getByRole('navigation', { name: 'Bulunduğunuz bölüm' })
    .getByRole('link', { name: 'Çalışma alanı', exact: true })
    .click();
  await page.waitForURL('https://localhost:8443/');
  const overviewQueue = page.getByRole('button', { name: 'Tüm takipleri aç' });
  await overviewQueue.click();
  await page
    .getByRole('dialog', { name: 'Takip kuyruğu' })
    .getByRole('button', { name: 'Takip kuyruğunu kapat' })
    .click();
  assert.equal(new URL(page.url()).pathname, '/');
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
    await page.waitForURL('https://localhost:8443/');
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
    await page.waitForURL('https://localhost:8443/');
  }
}

async function checkCustomerProfile(page) {
  const nav = page.getByRole('navigation', { name: 'Müşteri bölümleri' });
  const tabs = {
    Geçmiş: 'Müşteri geçmişi',
    İletişim: 'İletişim bilgileri',
    'Poliçeler ve yenilemeler': 'Poliçeler',
    Araçlar: 'Araçlar',
    'Teklif çalışmaları': 'Teklif çalışmaları',
  };
  const edge = (a, b) => {
    if (Math.abs(a - b) > 1) console.error('CUSTOMER_PROFILE_GEOMETRY', stage, a, b);
    assert.ok(Math.abs(a - b) <= 1);
  };
  await mkdir(profileEvidence, { recursive: true });
  for (const width of [1440, 1024, 768, 390, 320]) {
    stage = `profile-overview-${width}`;
    await page.setViewportSize({ width, height: 900 });
    await nav.getByRole('link', { name: 'Geçmiş' }).click();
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
    edge(overview.coverage.left, overview.content.left);
    edge(overview.content.top - overview.header.bottom, 16);
    assert.ok(overview.essentials.bottom <= overview.navigation.top);
    assert.ok(overview.navigation.bottom <= overview.content.top);
    assert.ok(overview.maxScroll <= 0, `Geçmiş overflows at ${width}px`);
    edge(overview.history.top, overview.content.top);
    edge(overview.history.left, overview.content.left);
    edge(overview.history.right, overview.content.right);
    edge(overview.coverage.top - overview.history.bottom, 16);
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
    await nav.getByRole('link', { name: 'Geçmiş' }).click();
    await page.getByRole('link', { name: 'Not ekle', exact: true }).click();
    await page.getByRole('heading', { name: 'Müşteri Notları', exact: true }).waitFor();
    await page.goBack();
    await nav
      .locator('a[aria-current="page"]')
      .and(nav.getByRole('link', { name: 'Geçmiş' }))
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
  await nav.getByRole('link', { name: 'Geçmiş' }).click();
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
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  // Windows uses installed Edge; other platforms can install Chromium through Playwright.
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  });
  for (const [index, user] of application.DEMO_USERS.entries()) {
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
    await page.getByRole('heading', { name: 'Genel Bakış', exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Muhasebe', exact: true }).count(), 0);
    await page.goto('https://localhost:8443/finance?view=OPEN');
    await page.waitForURL('https://localhost:8443/');
    await page.getByRole('heading', { name: 'Genel Bakış', exact: true }).waitFor();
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
    const readiness = page.getByRole('link', { name: 'İşletim durumu', exact: true });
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
      await page
        .getByLabel('Sigorta şirketi (zorunlu)', { exact: true })
        .selectOption('demo-insurer');
      await page
        .getByLabel('Şirket müşteri no (zorunlu)', { exact: true })
        .fill(`00-smoke-${index}-${type}`);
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
        stage = 'modern-archive-open-management';
        await page.getByRole('link', { name: 'Diğer müşteri işlemleri', exact: true }).click();
        stage = 'modern-archive-open-form';
        await page.getByRole('heading', { name: 'Müşteri işlemleri', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Müşteriyi arşivle', exact: true }).click();
        const archiveDialog = page.getByRole('dialog', { name: 'Müşteriyi arşivle' });
        stage = 'modern-archive-select-reason';
        await archiveDialog
          .getByRole('combobox', { name: 'Arşiv nedeni' })
          .selectOption('DATA_CLEANUP');
        stage = 'modern-archive-write';
        const archiveResponse = page.waitForResponse(
          (res) => res.url().endsWith('/archive') && res.request().method() === 'POST',
        );
        await archiveDialog
          .getByRole('button', { name: 'Arşivlemeyi onayla', exact: true })
          .click();
        const archive = await archiveResponse;
        if (archive.status() !== 200) {
          const { error } = await archive.json();
          console.error('SMOKE_ARCHIVE_RESULT', archive.status(), error?.code ?? 'UNKNOWN');
        }
        assert.equal(archive.status(), 200);
        stage = 'modern-archive-readback';
        await page
          .getByText('Bu müşteri arşivlenmiş. Geçmiş kayıtları korunur.', { exact: true })
          .waitFor();
        await page.getByRole('link', { name: 'Müşteri kartına dön', exact: true }).click();
        await page.getByRole('link', { name: 'İletişim', exact: true }).click();
        stage = 'modern-archive-denial';
        await page
          .getByText('Arşivlenmiş müşterinin iletişim bilgileri düzenlenemez.', { exact: true })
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
    assert.equal(savedPolicy.customerId, 'demo-customer-0');
    await page.getByRole('heading', { name: policyNumber, exact: true }).waitFor();
    await page.goto('https://localhost:8443/policies');
    await page.getByRole('heading', { name: 'Poliçeler', exact: true }).waitFor();
    await page.getByLabel('Poliçe numarası', { exact: true }).fill(policyNumber);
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
    assert.equal(await page.getByRole('link', { name: 'Hasar dosyaları', exact: true }).count(), 1);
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
        if (name === 'Harici kayıt numaraları')
          await page.getByText('Diğer işlemler', { exact: true }).click();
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
    await page.getByRole('link', { name: 'Genel Bakış', exact: true }).click();
    await page.getByRole('button', { name: 'Tüm takipleri aç', exact: true }).click();
    const queue = page.getByRole('dialog', { name: 'Takip kuyruğu' });
    await queue.waitFor();
    await queue.getByRole('button', { name: 'Takip kuyruğunu kapat' }).click();
    await queue.waitFor({ state: 'hidden' });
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
    await page.getByRole('link', { name: 'Kataloglar', exact: true }).click();
    await page.getByRole('heading', { name: 'Kataloglar', exact: true }).first().waitFor();
    await page.getByRole('link', { name: 'Genel Bakış', exact: true }).click();
    await page.goBack();
    assert.equal(new URL(page.url()).pathname, '/catalogs');
    await page.goForward();
    assert.equal(new URL(page.url()).pathname, '/');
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
  if (queueOnly)
    console.info(
      'FOLLOWUP_QUEUE_BROWSER PASS: owner and two members; 1440, 390 and 320 px; panel, task return, filters, focus and breadcrumbs.',
    );
  else if (offerOnly)
    console.info(
      'CUSTOMER_OFFER_CONTEXT PASS: 1440, 390 and 320 px; saved offer, authorized context and preserved form values.',
    );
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
