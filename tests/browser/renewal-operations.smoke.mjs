import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import console from 'node:console';
import process from 'node:process';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { demoCertificate, serveDemo } from '../../scripts/demo/https-server.mjs';

const origin = 'https://localhost:8443';
const cache = resolve('node_modules/.cache');
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, 'renewal-operations-'));
let demo, tls, server, browser;
let page;
let stage = 'fixture';
try {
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
  const app = await import(pathToFileURL(bundle).href);
  const passwords = Array.from({ length: 3 }, () => randomBytes(24).toString('hex'));
  demo = await app.openDemo(passwords);
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  });
  const date = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  await demo.db.batch([
    ...[2, 3, 4, 5].map((number) =>
      demo.db
        .prepare("INSERT INTO insurers(id,agency_id,code,name) VALUES(?,'demo-agency',?,?)")
        .bind('company-' + number, 'COMPANY' + number, 'Sentetik Sigorta ' + number),
    ),
    demo.db.prepare(
      "INSERT INTO customers(id,agency_id,type,display_name,company_title,assignee_membership_id) VALUES('quick-company','demo-agency','COMPANY','Sentetik Kurum','Sentetik Kurum','demo-member-ahmet')",
    ),
    demo.db
      .prepare(
        "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES('quick-policy','demo-agency','quick-company','demo-insurer','demo-product','demo-branch','demo-payment','demo-member-owner','TEST-QUICK','TESTQUICK',?,?,120000,'TRY')",
      )
      .bind(date(-366), date(-1)),
    demo.db.prepare(
      "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES('quick-renewal','demo-agency','quick-policy','demo-member-owner')",
    ),
    demo.db
      .prepare(
        "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind) VALUES('quick-task','demo-agency','quick-company','quick-renewal','RENEWAL_FOLLOWUP','Yenileme',?,'demo-member-owner','SYSTEM')",
      )
      .bind(date(1) + 'T06:00:00.000Z'),
  ]);
  page = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(20000);
  stage = 'employee-login';
  await page.goto(origin);
  await page.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[1].email);
  await page.getByLabel('Şifre', { exact: true }).fill(passwords[1]);
  await page.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  const action = async (customer, label) => {
    const row = page.getByRole('row').filter({ hasText: customer });
    await row.getByRole('button', { name: 'İşlem', exact: true }).click();
    await row.getByRole('link', { name: label, exact: true }).click();
  };
  const noOverflow = () =>
    page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth);

  if (process.argv.includes('--renew')) {
    stage = 'seed-renewal-matrix';
    for (const customer of [
      { id: 'renew-single', name: 'Sentetik Tek Poliçe' },
      { id: 'renew-multi', name: 'Sentetik Çok Poliçe' },
    ]) {
      await demo.db
        .prepare(
          "INSERT INTO customers(id,agency_id,type,display_name,company_title,assignee_membership_id) VALUES(?,'demo-agency','COMPANY',?,?,'demo-member-owner')",
        )
        .bind(customer.id, customer.name, customer.name)
        .run();
    }
    await demo.db.batch([
      demo.db.prepare(
        "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('renew-home','demo-agency','HOME','Konut','GENERAL')",
      ),
      demo.db.prepare(
        "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('renew-home-product','demo-agency','demo-insurer','renew-home','HOME','Konut')",
      ),
    ]);
    const scenarios = [
      {
        id: 'single',
        width: 1440,
        customer: 'renew-single',
        old: 'SENTETIK-TEK',
        branch: 'demo-branch',
        product: 'demo-product',
        days: 2,
      },
      {
        id: 'multi-auto',
        width: 390,
        customer: 'renew-multi',
        old: 'SENTETIK-KASKO',
        branch: 'demo-branch',
        product: 'demo-product',
        days: 3,
      },
      {
        id: 'multi-home',
        width: 320,
        customer: 'renew-multi',
        old: 'SENTETIK-KONUT',
        branch: 'renew-home',
        product: 'renew-home-product',
        days: 4,
      },
    ];
    const originId = (entry, kind) => 'matrix-' + kind + '-' + entry.id;
    for (const entry of scenarios) {
      const policy = originId(entry, 'policy'),
        renewal = originId(entry, 'renewal'),
        task = originId(entry, 'task');
      await demo.db.batch([
        demo.db
          .prepare(
            "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency) VALUES(?,'demo-agency',?,'demo-insurer',?,?,'demo-payment','demo-member-owner',?,?,?, ?,120000,'TRY')",
          )
          .bind(
            policy,
            entry.customer,
            entry.product,
            entry.branch,
            entry.old,
            entry.old.replaceAll('-', ''),
            date(-367),
            date(entry.days),
          ),
        demo.db
          .prepare(
            "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES(?,'demo-agency',?,'demo-member-owner')",
          )
          .bind(renewal, policy),
        demo.db
          .prepare(
            "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind) VALUES(?,'demo-agency',?,?,'RENEWAL_FOLLOWUP','Yenileme',?,'demo-member-owner','SYSTEM')",
          )
          .bind(task, entry.customer, renewal, date(entry.days) + 'T06:00:00.000Z'),
      ]);
    }
    const renewBrowser = async (entry, fromList) => {
      stage = 'renew-' + entry.id;
      await page.setViewportSize({ width: entry.width, height: 900 });
      await page.goto(origin + '/renewals');
      await page.getByRole('button', { name: '0–7 gün', exact: true }).click();
      const row = page.getByRole('row').filter({ hasText: entry.old });
      await row.getByRole('button', { name: 'İşlem', exact: true }).click();
      await row
        .getByRole('link', { name: fromList ? 'Poliçeyi yenile' : 'Görüşmeyi aç', exact: true })
        .click();
      if (!fromList)
        await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).click();
      const formHeading = page.getByRole('heading', {
        name: 'Yenilemeden yeni poliçe oluştur',
        exact: true,
      });
      await formHeading.waitFor();
      await page.getByText('Yenilenen poliçe ' + entry.old, { exact: false }).waitFor();
      let wonPost;
      const recordWon = (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/close-won')) {
          wonPost = { body: request.postDataJSON(), key: request.headers()['idempotency-key'] };
        }
      };
      page.on('request', recordWon);
      const form = page.getByRole('form', { name: 'Poliçelendirme adımları', exact: true });
      const offer = form.getByLabel('Kayıtlı teklif', { exact: false });
      await offer.selectOption('NONE');
      await form.getByRole('button', { name: 'Devam et', exact: true }).click();
      assert.equal(await form.getByLabel('Branş', { exact: false }).inputValue(), entry.branch);
      assert.equal(
        await form.getByLabel('Sigorta şirketi', { exact: false }).inputValue(),
        'demo-insurer',
      );
      assert.equal(await form.getByLabel('Ürün', { exact: true }).count(), 0);
      assert.equal(await noOverflow(), true);
      await form.getByLabel('Yeni poliçe numarası', { exact: false }).fill(entry.old + '-YENI');
      await form.getByLabel('Başlangıç tarihi', { exact: false }).fill(date(entry.days));
      await form.getByLabel('Bitiş tarihi', { exact: false }).fill(date(365 + entry.days));
      await form.getByLabel('Brüt prim', { exact: false }).fill('1500,50');
      await form.getByLabel('Ödeme yöntemi', { exact: false }).selectOption('demo-payment');
      await form.getByRole('button', { name: 'Devam et', exact: true }).click();
      await form.getByLabel('Poliçe ve ödeme bilgilerini kontrol ettim', { exact: true }).check();
      await form.getByRole('button', { name: 'Poliçeyi kaydet', exact: true }).click();
      await page.getByText(/Yeni poliçe kaydedildi/).waitFor();
      page.off('request', recordWon);
      assert.equal(new globalThis.URL(page.url()).searchParams.get('vade'), 'near');
      const result = await demo.db
        .prepare(
          "SELECT r.state,r.expiring_policy_id AS source,p.branch_id,p.customer_id,p.assignee_membership_id,p.gross_premium_minor FROM renewal_opportunities r JOIN renewal_policy_links l ON l.renewal_id=r.id AND l.status='ACTIVE' JOIN policies p ON p.id=l.new_policy_id WHERE r.id=?",
        )
        .bind(originId(entry, 'renewal'))
        .first();
      assert.deepEqual(result, {
        state: 'WON',
        source: originId(entry, 'policy'),
        branch_id: entry.branch,
        customer_id: entry.customer,
        assignee_membership_id: 'demo-member-ahmet',
        gross_premium_minor: 150050,
      });
      assert.ok(wonPost);
      await page.goto(origin + '/renewals/' + originId(entry, 'renewal') + '?section=renew');
      await page.getByText('Bu dönem için yeni poliçe kaydedildi.', { exact: false }).waitFor();
      assert.equal(
        await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByRole('button', { name: 'Yenilemeyi yeniden aç', exact: true }).count(),
        0,
      );
      console.info('RENEWAL_OPERATIONS PASS saved exact policy', entry.id, entry.width);
      return wonPost;
    };
    const multiHome = scenarios[2];
    stage = 'complete-standalone-followup';
    const previousTask = originId(multiHome, 'task');
    const oldRenewal = originId(multiHome, 'renewal');
    const csrf = (await (await page.request.get(origin + '/api/csrf-token')).json()).data.token;
    const complete = await page.request.post(
      origin + '/api/renewals/' + oldRenewal + '/tasks/' + previousTask + '/complete',
      {
        headers: {
          origin,
          'x-csrf-token': csrf,
          'idempotency-key': randomBytes(24).toString('hex'),
        },
        data: { expectedRenewalVersion: 1, expectedTaskVersion: 1 },
      },
    );
    assert.equal(complete.status(), 200, await complete.text());
    stage = 'renewal-window-and-independent-add';
    await demo.db
      .prepare("UPDATE agency_settings SET renewal_window_days=1 WHERE agency_id='demo-agency'")
      .run();
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(origin + '/renewals?q=' + scenarios[0].old);
    const earlyResponse = await page.request.get(
      origin + '/api/renewals/' + originId(scenarios[0], 'renewal'),
    );
    assert.equal(earlyResponse.status(), 200);
    assert.equal((await earlyResponse.json()).data.renewalAvailableOn, date(1));
    const listedEarly = await page.request.get(origin + '/api/renewals?q=' + scenarios[0].old);
    assert.equal(listedEarly.status(), 200);
    assert.equal((await listedEarly.json()).data.items[0].renewalAvailableOn, date(1));
    const earlyRow = page.getByRole('row').filter({ hasText: scenarios[0].old });
    const earlyTrigger = earlyRow.getByRole('button', { name: 'İşlem', exact: true });
    await earlyTrigger.scrollIntoViewIfNeeded();
    await earlyTrigger.click();
    assert.equal(await earlyTrigger.getAttribute('aria-expanded'), 'true');
    await page.locator('.renewal-row-unavailable').waitFor({ state: 'attached' });
    assert.equal(
      await earlyRow.getByRole('link', { name: 'Poliçeyi yenile', exact: true }).count(),
      0,
    );
    await earlyRow.getByRole('link', { name: 'Görüşmeyi aç', exact: true }).click();
    assert.equal(
      await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).isDisabled(),
      true,
    );
    await page.getByText(/Bu poliçe için yenileme.*tarihinde açılır/).waitFor();
    await page.getByRole('link', { name: 'Poliçe ekle', exact: true }).click();
    await page.getByRole('heading', { name: 'Yeni poliçe', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Yenilemeye dön', exact: true }).click();
    assert.equal(
      await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).isDisabled(),
      true,
    );
    await demo.db
      .prepare("UPDATE agency_settings SET renewal_window_days=30 WHERE agency_id='demo-agency'")
      .run();
    console.info('RENEWAL_OPERATIONS PASS future renewal guarded, add and back available');
    await renewBrowser(scenarios[0], true);
    await renewBrowser(scenarios[1], false);
    assert.equal(
      (
        await demo.db
          .prepare('SELECT state FROM renewal_opportunities WHERE id=?')
          .bind(oldRenewal)
          .first()
      ).state,
      'CONTACT_PENDING',
    );
    const completedBefore = await demo.db
      .prepare('SELECT * FROM tasks WHERE id=?')
      .bind(previousTask)
      .first();
    const saved = await renewBrowser(multiHome, true);
    assert.equal(saved.body.completedFollowup, true);
    assert.equal(saved.body.expectedPrimaryTaskId, previousTask);
    assert.deepEqual(
      await demo.db.prepare('SELECT * FROM tasks WHERE id=?').bind(previousTask).first(),
      completedBefore,
    );
    assert.deepEqual(
      await demo.db
        .prepare(
          "SELECT count(*) AS count,count(CASE WHEN status='OPEN' THEN 1 END) AS open FROM tasks WHERE renewal_id=?",
        )
        .bind(oldRenewal)
        .first(),
      { count: 2, open: 0 },
    );
    const replay = await page.request.post(origin + '/api/renewals/' + oldRenewal + '/close-won', {
      headers: { origin, 'x-csrf-token': csrf, 'idempotency-key': saved.key },
      data: saved.body,
    });
    assert.equal(replay.status(), 200, await replay.text());
    assert.equal((await replay.json()).replayed, true);
    console.info('RENEWAL_OPERATIONS PASS completed follow-up retained and exact request replayed');
  } else {
    stage = 'floating-menu';
    await page.goto(origin + '/renewals');
    const firstRow = page.getByRole('row').filter({ hasText: 'Deniz Yılmaz' });
    const trigger = firstRow.getByRole('button', { name: 'İşlem', exact: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await trigger.scrollIntoViewIfNeeded();
      const height = await firstRow.evaluate((row) => row.getBoundingClientRect().height);
      const measure = () => page.evaluate(() => globalThis.document.documentElement.scrollHeight);
      const pageHeight = await measure();
      await trigger.click();
      const menu = firstRow.getByRole('link', { name: 'Görüşmeyi aç', exact: true });
      await menu.waitFor();
      assert.equal(await firstRow.evaluate((row) => row.getBoundingClientRect().height), height);
      assert.equal(await measure(), pageHeight);
      assert.equal(await noOverflow(), true);
      await menu.press('Escape');
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    }
    await page.setViewportSize({ width: 390, height: 600 });
    const bottomRow = page.getByRole('row').filter({ hasText: 'İpek Koç' });
    const bottomTrigger = bottomRow.getByRole('button', { name: 'İşlem', exact: true });
    await bottomTrigger.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await bottomTrigger.click();
    const upperMenu = bottomRow.getByRole('link', { name: 'Görüşmeyi aç', exact: true });
    const menuBox = await upperMenu.boundingBox();
    const buttonBox = await bottomTrigger.boundingBox();
    assert.ok(buttonBox && menuBox && menuBox.y < buttonBox.y);
    await upperMenu.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    console.info('RENEWAL_OPERATIONS PASS floating menu and stable row heights at 1440, 390, 320');

    if (!process.argv.includes('--finish')) {
      stage = 'multiple-company-quotes';
      await page.goto(origin + '/renewals');
      await action('Deniz Yılmaz', 'Görüşmeyi aç');
      await page.getByRole('button', { name: 'Teklifler', exact: true }).click();
      for (const index of [1, 2, 3, 4, 5]) {
        if (index > 1)
          await page.getByRole('button', { name: 'Sigorta şirketi ekle', exact: true }).click();
        if (index === 2) await page.setViewportSize({ width: 390, height: 900 });
        const form = page.getByRole('form', { name: 'Teklif kaydı', exact: true });
        const insurer = form.getByLabel('Sigorta şirketi', { exact: true });
        await insurer
          .getByRole('option', { name: 'Anadolu Sigorta', exact: true })
          .waitFor({ state: 'attached' });
        if (index === 1) assert.equal(await insurer.inputValue(), 'demo-insurer');
        else await insurer.selectOption('company-' + index);
        await form
          .getByLabel('Teklif tutarı (TL)', { exact: true })
          .fill(String(index * 10000 + 100));
        await form.getByRole('button', { name: 'Tutarı kaydet', exact: true }).click();
        await page.getByText('Teklif tutarı kaydedildi.', { exact: true }).waitFor();
      }
      await page.getByText('Sentetik Sigorta 5', { exact: true }).waitFor();
      assert.equal(await noOverflow(), true);
      await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).click();
      await page
        .getByRole('heading', { name: 'Yenilemeden yeni poliçe oluştur', exact: true })
        .waitFor();
      console.info('RENEWAL_OPERATIONS PASS five insurers and direct policy form');
    }

    stage = 'quick-company-note';
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(origin + '/renewals');
    await page.getByRole('button', { name: 'Geciken', exact: true }).click();
    await action('Sentetik Kurum', 'Not ekle');
    const note = page.getByRole('form', { name: 'Yeni not', exact: true });
    await note.getByLabel('İç not', { exact: true }).fill('Tarayıcı provası için sentetik not');
    assert.equal(await note.getByLabel('İrtibat kişisi').count(), 0);
    await note.getByRole('button', { name: 'Notu kaydet', exact: true }).click();
    await page.getByText('Not kaydedildi.', { exact: true }).waitFor();
    assert.equal(new globalThis.URL(page.url()).searchParams.get('vade'), 'late');
    assert.equal(await noOverflow(), true);
    assert.equal(
      (
        await demo.db
          .prepare(
            "SELECT count(*) n FROM renewal_interactions WHERE renewal_id='quick-renewal' AND outcome='NOTE' AND company_contact_id IS NULL",
          )
          .first()
      ).n,
      1,
    );
    console.info('RENEWAL_OPERATIONS PASS company note without contact and overdue return');

    stage = 'loss-without-offer';
    await action('Sentetik Kurum', 'Yenilenmedi olarak kaydet');
    const loss = page.getByRole('form', { name: 'LOST sonuçlandırma', exact: true });
    await loss.waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loss.locator('select').first().selectOption('demo-loss-price');
    await page.setViewportSize({ width: 320, height: 900 });
    assert.equal(await loss.locator('select').first().inputValue(), 'demo-loss-price');
    assert.equal(await noOverflow(), true);
    const suggested = await loss
      .getByLabel('Takip zamanı · İstanbul', { exact: true })
      .inputValue();
    assert.equal(suggested.endsWith('T09:00'), true);
    const estimate = new Date(date(-1) + 'T00:00:00Z');
    estimate.setUTCFullYear(estimate.getUTCFullYear() + 1);
    estimate.setUTCDate(estimate.getUTCDate() - 30);
    assert.equal(suggested, estimate.toISOString().slice(0, 10) + 'T09:00');
    const knownDate = loss.getByLabel('Bilinen sonraki poliçe bitişi (isteğe bağlı)', {
      exact: true,
    });
    await knownDate.fill(date(90));
    assert.equal(
      await loss.getByLabel('Takip zamanı · İstanbul', { exact: true }).inputValue(),
      date(60) + 'T09:00',
    );
    await knownDate.fill('');
    assert.equal(
      await loss.getByLabel('Takip zamanı · İstanbul', { exact: true }).inputValue(),
      suggested,
    );
    await loss.getByLabel(/sonucunu ve seçili nedeni/).check();
    await loss.getByRole('button', { name: 'Yenilenmedi olarak kaydet', exact: true }).click();
    await page.getByText(/Yenilenmedi sonucu kaydedildi.*Sonraki dönem/).waitFor();
    assert.deepEqual(
      await demo.db
        .prepare(
          "SELECT status, assignee_membership_id, completed_by_membership_id FROM tasks WHERE id='quick-task'",
        )
        .first(),
      {
        status: 'COMPLETED',
        assignee_membership_id: 'demo-member-owner',
        completed_by_membership_id: 'demo-member-ahmet',
      },
    );
    assert.equal(await page.getByRole('row').filter({ hasText: 'Sentetik Kurum' }).count(), 0);
    await page.getByRole('button', { name: 'Yenilenmeyenler', exact: true }).click();
    const lostRow = page.getByRole('row').filter({ hasText: 'Sentetik Kurum' });
    await lostRow.waitFor();
    assert.equal(await lostRow.getByRole('button', { name: 'İşlem', exact: true }).count(), 0);
    await lostRow.getByRole('link', { name: 'Sentetik Kurum', exact: true }).click();
    await page.getByText('Bu dönem yenilenmedi olarak kapandı.', { exact: false }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).count(),
      0,
    );
    await page.getByRole('button', { name: 'Yenilemeyi yeniden aç', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Yenilemelere dön', exact: true }).click();
    await page.getByRole('button', { name: 'Sonraki dönem', exact: true }).click();
    const followup = page.getByRole('row').filter({ hasText: 'Sentetik Kurum' });
    await followup.getByRole('link', { name: 'Takibi aç', exact: true }).click();
    await page.getByRole('link', { name: 'Yenilemelere dön', exact: true }).click();
    await followup.waitFor();
    assert.equal(await page.getByRole('row').filter({ hasText: 'Sentetik Kurum' }).count(), 1);
    console.info(
      'RENEWAL_OPERATIONS PASS loss without quote, single next cycle, mobile queue return',
    );
  }
} catch (error) {
  console.error('RENEWAL_OPERATIONS FAIL', stage, String(error).split('\n').slice(0, 4).join('\n'));
  process.exitCode = 1;
  if (page) {
    console.error(
      'RENEWAL_OPERATIONS context',
      await page.getByRole('heading').allTextContents(),
      await page.getByRole('alert').allTextContents(),
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await demo?.dispose();
  await tls?.dispose();
  if (directory.startsWith(cache + sep)) await rm(directory, { recursive: true, force: true });
}
