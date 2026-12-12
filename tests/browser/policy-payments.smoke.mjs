import console from 'node:console';
import process from 'node:process';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { demoCertificate, serveDemo } from '../../scripts/demo/https-server.mjs';

const origin = 'https://localhost:8443';
const cache = resolve('node_modules/.cache');
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, 'policy-payments-'));
let demo, tls, server, browser, page;
let stage = 'setup';
try {
  const bundle = join(directory, 'application.mjs');
  await build({
    entryPoints: ['scripts/demo/application.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
  const app = await import(pathToFileURL(bundle).href);
  const passwords = Array.from({ length: 3 }, () => randomBytes(24).toString('hex'));
  demo = await app.openDemo(passwords);
  const migration = await readFile('db/migrations/0043_policy_payment_options.sql', 'utf8');
  const seed = migration
    .split('--> statement-breakpoint')
    .find((sql) => sql.trim().startsWith('WITH choices'));
  assert.ok(seed);
  await demo.db.prepare(seed.trim()).run();
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  });
  page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(20000);
  await page.goto(origin);
  await page.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[1].email);
  await page.getByLabel('Şifre', { exact: true }).fill(passwords[1]);
  await page.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  const csrf = (await (await page.request.get(origin + '/api/csrf-token')).json()).data.token;
  const post = async (path, body, status = 201, method = 'POST') => {
    const response = await page.request.fetch(origin + path, {
      method,
      timeout: 25000,
      data: body,
      headers: { origin, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() },
    });
    const result = await response.json();
    assert.equal(response.status(), status, result.error?.code);
    return result.data;
  };
  const labels = ['Seçin', 'Sanal POS', 'Mail Order', 'Havale / Nakit', 'Açık vade'];
  const versionPath = origin + '/client-version.json';
  stage = 'client-update';
  const currentVersion = await page.request.get(versionPath);
  assert.match(currentVersion.headers()['cache-control'], /no-store/);
  const { entry } = await currentVersion.json();
  assert.equal(entry, await page.locator('script[type="module"][src]').getAttribute('src'));
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto(origin + '/policies/new?customerId=demo-customer-0');
  const number = page.getByLabel('Poliçe numarası', { exact: true });
  await number.fill('YAYIN-TASLAĞI');
  const refresh = page.getByRole('button', { name: 'Sayfayı yenile', exact: true });
  assert.equal(await refresh.count(), 0);
  await page.route(versionPath, (route) =>
    route.fulfill({ json: { entry: '/assets/index-next.js' } }),
  );
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await refresh.waitFor();
  assert.equal(await number.inputValue(), 'YAYIN-TASLAĞI');
  assert.equal(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
    true,
  );
  const beforeRefreshUrl = page.url();
  await page.unroute(versionPath);
  await Promise.all([page.waitForEvent('domcontentloaded'), refresh.click()]);
  await number.waitFor();
  assert.equal(page.url(), beforeRefreshUrl);
  assert.equal(await refresh.count(), 0);
  console.info('POLICY_PAYMENTS PASS version notice, current route and draft before reload');
  const horizon = [
    { flow: 'new', width: 1440, payment: 'Sanal POS', installments: 1 },
    { flow: 'new', width: 390, payment: 'Havale / Nakit', installments: null },
    { flow: 'renewal', width: 1440, payment: 'Mail Order', installments: 1 },
    { flow: 'renewal', width: 320, payment: 'Sanal POS', installments: 9 },
    { flow: 'offer', width: 1440, payment: 'Açık vade', installments: null },
    { flow: 'offer', width: 390, payment: 'Mail Order', installments: 9 },
  ];
  let savedFirst;
  for (const [index, scenario] of horizon.entries()) {
    const { flow, width, payment, installments } = scenario;
    if (process.argv.includes('--offer-only') && flow !== 'offer') continue;
    const customer = 'demo-customer-' + index;
    const policyNumber = 'PAYMENT-B-' + index;
    let sale;
    stage = flow + '-' + width;
    console.info('POLICY_PAYMENTS checking', stage);
    await page.setViewportSize({ width, height: 900 });
    if (flow === 'new') {
      await page.goto(origin + '/policies/new?customerId=' + customer);
    } else if (flow === 'renewal') {
      const source = await demo.db
        .prepare('SELECT id FROM renewal_opportunities WHERE expiring_policy_id=?')
        .bind('demo-policy-' + index)
        .first();
      await page.goto(origin + '/renewals/' + source.id + '?section=renew');
      await page.getByRole('heading', { name: 'Yenilemeden yeni poliçe oluştur' }).waitFor();
    } else {
      const dueAt = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
      console.info('POLICY_PAYMENTS creating offer');
      sale = await post('/api/customers/' + customer + '/sales-cases', {
        context: 'NEW_BUSINESS',
        branchId: 'demo-branch',
        cycleDate: null,
        dateBasis: 'MANUAL',
        followup: { dueAt },
        confirmSimilar: true,
      });
      console.info('POLICY_PAYMENTS saving offer amount');
      const price = await post('/api/sales-cases/' + sale.caseId + '/prices', {
        expectedCaseVersion: 1,
        insurerId: 'demo-insurer',
        amountMinor: 150050,
        currency: 'TRY',
        termsNote: null,
        offeredPeriod: null,
      });
      let version = price.caseVersion;
      for (const event of ['SHARED', 'CUSTOMER_ACCEPTED']) {
        console.info('POLICY_PAYMENTS offer event', event);
        const res = await post('/api/sales-cases/' + sale.caseId + '/price-events', {
          expectedCaseVersion: version,
          expectedTaskId: sale.taskId,
          expectedTaskVersion: sale.taskVersion,
          revisionId: price.revisionId,
          event,
          occurredAt: new Date().toISOString(),
        });
        version = res.caseVersion;
      }
      console.info('POLICY_PAYMENTS offer accepted, opening screen');
      await page.goto(origin + '/sales-cases/' + sale.caseId, {
        timeout: 20000,
        waitUntil: 'domcontentloaded',
      });
      console.info('POLICY_PAYMENTS offer screen opened');
      await page.getByRole('button', { name: 'Poliçelendirme', exact: true }).click();
      await page.getByRole('button', { name: 'Poliçelendir', exact: true }).click();
      await page.getByRole('button', { name: 'Yeni poliçe kaydet', exact: true }).click();
      console.info('POLICY_PAYMENTS issuance form opened');
    }
    const form = page.getByRole('form', {
      name: flow === 'new' ? 'Poliçe sözleşme formu' : 'Poliçelendirme adımları',
    });
    if (flow !== 'new') {
      const source = form.getByLabel('Kayıtlı teklif', { exact: false });
      if (flow === 'offer') {
        const option = source.locator('option[value^="price:"]');
        console.info('POLICY_PAYMENTS waiting for accepted price');
        await option.waitFor({ state: 'attached', timeout: 10000 });
        await source.selectOption(await option.getAttribute('value'));
      } else await source.selectOption('NONE');
      await form.getByRole('button', { name: 'Devam et', exact: true }).click();
    } else {
      await form.getByLabel('Branş', { exact: true }).selectOption('demo-branch');
    }
    const methods = form.getByRole('combobox', { name: /Ödeme yöntemi/ });
    await methods.waitFor();
    assert.deepEqual(
      (await methods.locator('option').allTextContents()).map((name) => name.trim()),
      labels,
    );
    await methods.selectOption({ label: payment });
    const term = form.getByLabel('Taksit sayısı', { exact: false });
    if (installments !== null) {
      assert.deepEqual(
        (await term.locator('option').allTextContents()).slice(1),
        Array.from({ length: 9 }, (_, i) => i + 1 + ' taksit'),
      );
      await term.selectOption(String(installments));
    } else assert.equal(await term.count(), 0);
    await form
      .getByLabel(flow === 'new' ? 'Poliçe numarası' : 'Yeni poliçe numarası', {
        exact: flow === 'new',
      })
      .fill(policyNumber);
    const start = form.getByLabel('Başlangıç tarihi', { exact: false });
    const end = form.getByLabel('Bitiş tarihi', { exact: false });
    await start.fill('2028-02-29');
    assert.equal(await end.inputValue(), '2029-02-28');
    const manual = index % 2 === 1;
    if (manual) {
      await end.fill('2028-09-30');
      await start.fill('2028-03-02');
      assert.equal(await end.inputValue(), '2028-09-30');
    } else {
      await start.fill('2028-03-01');
      assert.equal(await end.inputValue(), '2029-03-01');
    }
    const premium = form.getByLabel('Brüt prim', { exact: false });
    if (flow === 'offer') {
      assert.equal(await premium.inputValue(), '1500.50');
      assert.equal(await premium.isVisible(), false);
      if (width === 1440) {
        await form.getByText('Tekliften aktarılan bilgileri incele veya değiştir').click();
        await premium.waitFor({ state: 'visible' });
        assert.equal(await premium.isEditable(), true);
      }
    } else await premium.fill('1500,50');
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      true,
    );
    if (flow === 'new') {
      await form.getByRole('button', { name: 'Poliçeyi oluştur', exact: true }).click();
      await page
        .getByText('Poliçe kaydedildi ve güncel detay doğrulandı.', { exact: true })
        .waitFor();
    } else {
      await form.getByRole('button', { name: 'Devam et', exact: true }).click();
      console.info('POLICY_PAYMENTS submitting', flow);
      const path = flow === 'renewal' ? '/close-won' : '/issue-policy';
      let savedResponse;
      page.on('response', (response) => {
        if (response.request().method() === 'POST' && response.url().endsWith(path)) {
          savedResponse = response.status();
          console.info('POLICY_PAYMENTS write response', flow, savedResponse);
        }
      });
      await form
        .getByRole('button', { name: 'Poliçeyi kaydet', exact: true })
        .press('Enter', { timeout: 8000 });
      console.info('POLICY_PAYMENTS submit activated', flow);
      for (let poll = 0; savedResponse === undefined && poll < 35; poll++) await delay(1000);
      assert.equal(savedResponse, 201, 'The policy form did not return HTTP 201');
      for (let poll = 0; poll < 35; poll++) {
        const exists = await demo.db
          .prepare('SELECT 1 FROM policies WHERE policy_number=?')
          .bind(policyNumber)
          .first();
        if (exists) break;
        await delay(1000);
      }
    }
    const stored = await demo.db
      .prepare(
        `SELECT p.id,p.customer_id,p.start_date,p.end_date,pm.name,
       COALESCE(p.single_installment_count,p.installment_count) installments
       FROM policies p JOIN payment_methods pm ON pm.agency_id=p.agency_id AND pm.id=p.payment_method_id WHERE p.policy_number=?`,
      )
      .bind(policyNumber)
      .first();
    assert.deepEqual(
      { ...stored, id: undefined },
      {
        id: undefined,
        customer_id: customer,
        start_date: manual ? '2028-03-02' : '2028-03-01',
        end_date: manual ? '2028-09-30' : '2029-03-01',
        name: payment,
        installments,
      },
    );
    const response = await page.request.get(origin + '/api/policies/' + stored.id);
    assert.equal(response.status(), 200);
    const saved = (await response.json()).data;
    assert.equal(saved.installmentCount, installments);
    assert.equal(saved.grossPremiumMinor, 150050);
    if (payment === 'Sanal POS') savedFirst ??= stored.id;
    console.info('POLICY_PAYMENTS PASS', flow, width, payment, installments);
  }

  stage = 'historical-and-validation';
  const historical = (await (await page.request.get(origin + '/api/policies/demo-policy-0')).json())
    .data;
  assert.equal(historical.paymentMethod.name, 'Peşin');
  assert.equal(historical.installmentCount, null);
  if (savedFirst) {
    const policy = (await (await page.request.get(origin + '/api/policies/' + savedFirst)).json())
      .data;
    const changes = [
      'installmentCount',
      'paymentMethodId',
      'customerId',
      'insurerId',
      'productId',
      'branchId',
      'startDate',
      'endDate',
      'currency',
    ].reduce((acc, key) => ({ ...acc, [key]: policy[key] }), {
      policyNumber: 'INVALID-PAYMENT-B',
      grossPremium: '100.00',
    });
    for (const [count, status] of [
      [null, 409],
      [0, 400],
      [10, 409],
    ])
      await post('/api/policies', { ...changes, installmentCount: count }, status);
    const cash = (
      await demo.db.prepare("SELECT id FROM payment_methods WHERE code='CRM_CASH_TRANSFER'").first()
    ).id;
    await post('/api/policies', { ...changes, paymentMethodId: cash, installmentCount: 1 }, 409);
    const updated = await post(
      '/api/policies/' + savedFirst,
      { expectedVersion: policy.version, installmentCount: 9 },
      200,
      'PATCH',
    );
    assert.equal(updated.installmentCount, 9);
    assert.deepEqual(
      await demo.db
        .prepare('SELECT single_installment_count,installment_count FROM policies WHERE id=?')
        .bind(savedFirst)
        .first(),
      { single_installment_count: null, installment_count: 9 },
    );
    await assert.rejects(
      demo.db.prepare('UPDATE policies SET installment_count=10 WHERE id=?').bind(savedFirst).run(),
      /POLICY_INSTALLMENT_SEMANTICS_INVALID/,
    );
  }
  console.info('POLICY_PAYMENTS PASS historical details and applicable D1 guards');
} catch (error) {
  console.error('POLICY_PAYMENTS FAIL', stage, error.message);
  if (page)
    console.error(
      'POLICY_PAYMENTS screen',
      await page.getByRole('heading').allTextContents(),
      await page.getByRole('alert').allTextContents(),
    );
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  await tls?.dispose();
  await demo?.dispose();
  assert.ok(directory.startsWith(cache + sep));
  await rm(directory, { recursive: true, force: true });
}
