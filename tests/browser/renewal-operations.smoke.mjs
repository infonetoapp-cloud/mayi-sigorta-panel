import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL, URL } from 'node:url';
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
  demo = await app.openDemo(
    passwords,
    process.argv.includes('--registration')
      ? { companyRegistrationActors: app.DEMO_USERS.slice(0, 2).map((u) => u.id) }
      : {},
  );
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
  if (['--renew', '--tracking', '--search'].some((flag) => process.argv.includes(flag))) {
    await demo.db.batch(
      ['finance.read', 'finance.manage'].map((permission) =>
        demo.db
          .prepare(
            "INSERT INTO membership_permissions(id,membership_id,permission_code,scope,finance_approved) VALUES(?,'demo-member-ahmet',?,'UNSCOPED',1)",
          )
          .bind('test-' + permission, permission),
      ),
    );
  }
  if (process.argv.includes('--finance')) {
    stage = 'approve-collections';
    const owner = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 850 },
    });
    owner.setDefaultTimeout(20000);
    await owner.goto(origin);
    await owner.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[0].email);
    await owner.getByLabel('Şifre', { exact: true }).fill(passwords[0]);
    await owner.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
    await owner.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    await owner.goto(origin + '/personnel');
    const permissions = async () =>
      (
        await demo.db
          .prepare(
            "SELECT permission_code code,finance_approved approved FROM membership_permissions WHERE membership_id='demo-member-ahmet' AND permission_code LIKE 'finance.%' ORDER BY permission_code",
          )
          .all()
      ).results.map((g) => [g.code, g.approved]);
    await owner
      .locator('tr')
      .filter({ hasText: app.DEMO_USERS[1].email })
      .getByRole('button', { name: 'İzinleri düzenle' })
      .click();
    await owner.getByText(/Çalışan gördüğü poliçelere ödeme girebilir/).waitFor();
    assert.equal(
      await owner.getByRole('button', { name: 'Tahsilat girişini taslağa ekle' }).count(),
      0,
    );
    const saveBox = await owner.getByRole('button', { name: 'İzinleri kaydet' }).boundingBox();
    assert(saveBox && saveBox.y >= 0 && saveBox.y + saveBox.height <= 850);
    assert.deepEqual(await permissions(), []);
    assert(
      await owner.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    const [approval] = await Promise.all([
      owner.waitForResponse((r) => r.url().endsWith('/api/personnel/owner/commands')),
      owner.getByRole('button', { name: 'İzinleri kaydet' }).click(),
    ]);
    assert.equal(approval.ok(), true);
    assert.equal(await owner.getByRole('dialog', { name: 'Şifrenizi doğrulayın' }).count(), 0);
    assert.deepEqual(await permissions(), [
      ['finance.manage', 1],
      ['finance.read', 1],
    ]);
    await owner.close();
    console.info('COLLECTIONS PASS automatic on member save, no correction grant');
    await demo.db
      .prepare(
        "UPDATE policies SET gross_premium_minor=1200000,version=version+1 WHERE id='quick-policy'",
      )
      .run();
  }
  stage = 'employee-login';
  await page.goto(origin);
  await page.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[1].email);
  await page.getByLabel('Şifre', { exact: true }).fill(passwords[1]);
  await page.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await page.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  const action = async (customer, label) => {
    const row = page.getByRole('row').filter({ hasText: customer });
    if (label !== 'Görüşmeyi aç')
      await row.getByRole('button', { name: 'İşlem', exact: true }).click();
    await row.getByRole('link', { name: label, exact: true }).click();
  };
  const noOverflow = () =>
    page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth);

  const seedRenewalMatrix = async () => {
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
        plate: '34 AAA 111',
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
        days: 3,
      },
      {
        id: 'multi-auto-second',
        width: 1440,
        customer: 'renew-multi',
        old: 'SENTETIK-DIGER',
        branch: 'demo-branch',
        product: 'demo-product',
        days: 3,
        plate: '06 BBB 222',
      },
    ];
    if (process.argv.includes('--cancel')) {
      scenarios.push({ ...scenarios[2], id: 'second-home', old: 'SENTETIK-KONUT-2' });
    }
    if (process.argv.includes('--two-staff')) {
      scenarios.push({ ...scenarios[2], id: 'race', old: 'RACE-HOME', customer: 'quick-company' });
    }
    const evidence = 'dist/release-audit/multi-vehicle';
    await mkdir(evidence, { recursive: true });
    await demo.db
      .prepare(
        "UPDATE insurance_branches SET supports_vehicle_details=1,version=version+1 WHERE id='demo-branch'",
      )
      .run();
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
      if (entry.plate) {
        const details = JSON.stringify({ plate: entry.plate });
        await demo.db.batch([
          demo.db
            .prepare(
              "INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate) VALUES(?,'demo-agency',?,?,?)",
            )
            .bind(
              originId(entry, 'vehicle'),
              entry.customer,
              details,
              entry.plate.replaceAll(' ', ''),
            ),
          demo.db
            .prepare(
              "INSERT INTO policy_vehicle_snapshots(policy_id,agency_id,customer_id,vehicle_id,vehicle_version,details_json) VALUES(?,'demo-agency',?,?,1,?)",
            )
            .bind(policy, entry.customer, originId(entry, 'vehicle'), details),
        ]);
      }
    }
    return { scenarios, originId, evidence };
  };
  if (process.argv.includes('--search')) {
    stage = 'search-contact';
    await page.setViewportSize({ width: 375, height: 830 });
    await page.goto(origin + '/renewals');
    const row = page.getByRole('row').filter({ hasText: 'Deniz Yılmaz' }).first();
    await row.getByRole('button', { name: /telefonunu göster/ }).click();
    await row.getByRole('button', { name: 'Telefon ekle' }).click();
    await row.getByLabel('Telefon numarası').fill('05325551122');
    await row.getByRole('button', { name: 'Kaydet', exact: true }).click();
    await row.locator('a[href^="tel:"]').waitFor();
    assert(await noOverflow());
    for (const [path, field] of [
      ['/renewals', '.inbox-search input'],
      ['/customers', 'input[type=search]'],
      ['/policies', '#policy-search'],
      ['/finance', 'input[name=q]'],
    ]) {
      await page.goto(origin + path);
      const box = page.locator('main ' + field).first();
      for (const needle of ['niz', 'yil', '0532 555 11 22', 'DEMO-0']) {
        stage = 'partial lookup ' + path + ' ' + needle;
        const response = page.waitForResponse((res) => {
          const url = new URL(res.url());
          return (
            url.pathname.startsWith('/api/') &&
            (url.searchParams.get('q') === needle ||
              url.searchParams.get('search') === needle ||
              (res.request().postData() ?? '').includes(needle))
          );
        });
        await box.fill(needle);
        assert.equal((await response).status(), 200);
        await page.getByText('Deniz Yılmaz', { exact: true }).first().waitFor();
        assert(await noOverflow());
      }
    }
    console.info(
      'SEARCH PASS staff added missing phone, partial name, Turkish spelling, phone and policy on four lists',
    );
  } else if (process.argv.includes('--branch')) {
    stage = 'owner-create-common-branch';
    const owner = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 850 },
    });
    owner.setDefaultTimeout(20000);
    await owner.goto(origin);
    await owner.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[0].email);
    await owner.getByLabel('Şifre', { exact: true }).fill(passwords[0]);
    await owner.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
    await owner.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    await owner.goto(origin + '/catalogs');
    const press = (name) => owner.getByRole('button', { name, exact: true }).click();
    await press('Sigorta Şirketleri');
    const insurer = owner.getByRole('row').filter({ hasText: 'Sentetik Sigorta 4' });
    await insurer.getByRole('button', { name: 'Pasifleştir' }).click();
    await owner.locator('.catalog-editor').getByRole('button', { name: 'Pasifleştir' }).click();
    await insurer.waitFor({ state: 'hidden' });
    await owner.getByLabel('Pasif kayıtları göster').check();
    await press('Branşlar');
    await owner.getByText(/Yeni branşlar bu acentedeki/).waitFor();
    await press('Yeni kayıt ekle');
    const name = 'Sentetik Mesleki Sorumluluk';
    await owner.getByLabel('Kayıt adı').fill(name);
    assert.equal(await owner.getByLabel('Kayıt kodu').inputValue(), 'SENTETIK_MESLEKI_SORUMLULUK');
    await owner.getByLabel('Kayıt kodu').fill('MESLEKI');
    await owner.getByLabel('Branş veri sınıfı').selectOption('GENERAL');
    const [created] = await Promise.all([
      owner.waitForResponse(
        (r) => r.url().endsWith('/api/catalogs/branches') && r.request().method() === 'POST',
      ),
      press('Kaydet'),
    ]);
    assert.equal(created.status(), 201);
    const branchId = (await created.json()).data.id;
    await owner.getByRole('rowheader', { name }).waitFor();
    stage = 'reopen-insurer';
    await press('Sigorta Şirketleri');
    await owner.getByLabel('Pasif kayıtları göster').check();
    await insurer.getByRole('button', { name: 'Yeniden aç' }).click();
    await owner.locator('.catalog-editor').getByRole('button', { name: 'Yeniden aç' }).click();
    await insurer.getByText('Etkin', { exact: true }).waitFor();
    await press('Diğer kataloglar');
    await press('Ürünler');
    stage = 'owner-company-filter';
    const company = owner.getByLabel('Sigorta şirketine göre göster');
    await company.selectOption('company-4');
    await owner.getByRole('rowheader').filter({ hasText: name }).waitFor();
    const restored = owner.getByRole('rowheader');
    assert.equal(await restored.count(), 2);
    assert.match(await restored.filter({ hasText: 'Kasko' }).innerText(), /Sentetik Sigorta 4/);
    assert.match(await restored.filter({ hasText: name }).innerText(), /Sentetik Sigorta 4/);
    assert(
      await owner.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    await owner.close();
    stage = 'employee-use-common-branch';
    await page.goto(origin + '/policies/new?customerId=quick-company');
    const field = (label) => page.getByLabel(label, { exact: true });
    const products = (
      await demo.db
        .prepare(
          "SELECT id,insurer_id FROM insurance_products WHERE branch_id=? AND status='ACTIVE'",
        )
        .bind(branchId)
        .all()
    ).results;
    assert.equal(products.length, 5);
    for (const id of ['demo-insurer', 'company-2', 'company-3', 'company-4', 'company-5']) {
      await field('Sigorta şirketi').selectOption(id);
      await field('Branş').selectOption(branchId);
      await page.getByText(/Ürün otomatik seçildi/).waitFor();
      assert.equal(await field('Branş').inputValue(), branchId);
    }
    await field('Poliçe numarası').fill('STAFF-MESLEKI');
    await field('Brüt prim').fill('5250,50');
    const [result] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/api/policies') && r.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Poliçeyi oluştur', exact: true }).click(),
    ]);
    assert.equal(result.status(), 201);
    const saved = (await result.json()).data;
    assert.equal(saved.insurerId, 'company-5');
    assert.equal(saved.productId, products.find((p) => p.insurer_id === 'company-5').id);
    await page.getByRole('heading', { name: 'STAFF-MESLEKI', exact: true }).waitFor();
    console.info('BRANCH PASS owner creates once, employee selects across five insurers and saves');
  } else if (process.argv.includes('--cancel')) {
    const { scenarios, originId } = await seedRenewalMatrix();
    const [, car, home, other, secondHome] = scenarios;
    const profile = origin + '/customers/renew-multi?section=policies';
    const list = origin + '/policies?search=SENTETIK&searchMode=prefix';
    const select = (actor, item) =>
      actor.getByRole('link', { name: 'İptal et · ' + item.old, exact: true });
    const read = async (item) =>
      demo.db
        .prepare(
          `SELECT p.status,r.state,t.status task FROM policies p
    JOIN renewal_opportunities r ON r.expiring_policy_id=p.id JOIN tasks t ON t.renewal_id=r.id WHERE p.id=?`,
        )
        .bind(originId(item, 'policy'))
        .first();
    const before = await read(other);
    const vehicles = async () =>
      (
        await demo.db
          .prepare(
            "SELECT * FROM policy_vehicle_snapshots WHERE customer_id='renew-multi' ORDER BY policy_id",
          )
          .all()
      ).results;
    const plates = await vehicles();
    assert.equal(plates.length, 2);
    const owner = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 900 },
    });
    owner.setDefaultTimeout(15000);
    await owner.goto(origin);
    await owner.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[0].email);
    await owner.getByLabel('Şifre', { exact: true }).fill(passwords[0]);
    await owner.getByRole('button', { name: 'Giriş Yap' }).click();
    await owner.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    for (const [actor, item, url, width] of [
      [page, car, profile, 320],
      [owner, home, list, 1440],
    ]) {
      stage = 'cancel-' + item.id;
      await actor.setViewportSize({ width, height: 875 });
      await actor.goto(url);
      await select(actor, item).waitFor();
      const fits = () =>
        actor.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        );
      assert(await fits());
      await select(actor, item).scrollIntoViewIfNeeded();
      await actor.screenshot({ path: 'dist/cancel-list-' + width + '.png' });
      await select(actor, item).click();
      const form = actor.getByRole('form', { name: 'İptal bilgileri' });
      await form.waitFor();
      const context = actor.getByLabel('İlgili kayıt');
      await context.getByText(item.old, { exact: true }).waitFor();
      await context.getByText(item.plate ? /34 AAA 111/ : /Konut/).waitFor();
      assert(!(await context.innerText()).includes(other.old));
      const sale = form.getByLabel('Araç veya konut satıldı');
      assert.equal(await sale.isChecked(), false);
      await sale.check();
      assert.equal(await form.getByLabel(/Açıklama/).count(), 0);
      assert(await fits());
      await actor.screenshot({ path: 'dist/cancel-' + width + '.png', fullPage: true });
      if (item === car) {
        await form.getByRole('button', { name: 'Vazgeç' }).click();
        await actor.waitForURL(url);
        assert.deepEqual(await read(car), before);
        await select(actor, item).click();
        await sale.check();
        await owner.goto(list);
        await select(owner, item).click();
        await owner.getByLabel('Araç veya konut satıldı').check();
      }
      stage = 'save-' + item.id;
      await form.getByRole('button', { name: 'İptali kaydet' }).click();
      await actor.getByText(/Poliçe iptal edildi\. İlgili açık/).waitFor();
      assert.deepEqual(await read(item), { status: 'CANCELLED', state: 'LOST', task: 'COMPLETED' });
      assert.deepEqual(await read(other), before);
      assert.deepEqual(await read(secondHome), before);
      if (item === car) {
        assert.deepEqual(await read(home), before);
        stage = 'conflict-after-cancel';
        await owner.getByRole('button', { name: 'İptali kaydet' }).click();
        await owner.getByRole('button', { name: /Taslağı koru/ }).click();
        await owner.getByText(/İkinci kayıt oluşturulmadı/).waitFor();
        assert.equal(await owner.getByRole('button', { name: 'İptali kaydet' }).count(), 0);
        assert.deepEqual(
          await demo.db
            .prepare('SELECT count(*) n FROM policy_cancellations WHERE policy_id=?')
            .bind(originId(car, 'policy'))
            .first(),
          { n: 1 },
        );
      }
      assert.deepEqual(await vehicles(), plates);
      await actor
        .getByRole('button', {
          name: item === car ? 'Müşterinin poliçelerine dön' : 'Poliçe listesine dön',
        })
        .click();
      await actor.waitForURL(url);
      await select(actor, other).waitFor();
      assert.equal(await select(actor, item).count(), 0);
      if (item === car)
        await actor
          .getByText(/SENTETIK-KASKO/)
          .first()
          .waitFor();
    }
    stage = 'cancel-detail';
    await page.goto(origin + '/policies/' + originId(other, 'policy'));
    const more = page.getByText('Diğer işlemler', { exact: true });
    const sectionLink = (name) => page.getByRole('link', { name, exact: true });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await select(page, other).waitFor();
      await more.waitFor();
      const extra = [
        'Sigortalılar ve lehtarlar',
        'Zeyiller (poliçe değişiklikleri)',
        'Harici kayıt numaraları',
      ];
      for (const name of extra) assert.equal(await sectionLink(name).count(), 0);
      await more.click();
      assert.equal(await sectionLink(extra[0]).count(), 0);
      await page.getByText('Eski kayıtlar', { exact: true }).click();
      for (const name of extra) {
        await sectionLink(name).click();
        await page.getByRole('heading', { name, exact: true }).waitFor();
        assert(await noOverflow());
      }
      await page.reload();
      await page.getByRole('heading', { name: extra[2], exact: true }).waitFor();
      await sectionLink('Poliçe bilgileri').click();
    }
    await select(page, other).click();
    await page.getByRole('button', { name: 'Poliçeye dön' }).click();
    await select(page, other).waitFor();
    assert.deepEqual(await read(other), before);
    stage = 'vehicle-enable';
    await demo.db
      .prepare(
        "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification) VALUES('traffic-test','demo-agency','TRAFIK','Trafik','GENERAL')",
      )
      .run();
    await owner.setViewportSize({ width: 320, height: 820 });
    await owner.goto(origin + '/policies?status=VEHICLE_REVIEW');
    const enable = owner.getByRole('button', { name: 'Trafik için aç' });
    await enable.waitFor();
    assert(
      await owner.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    await Promise.all([
      owner.waitForResponse(
        (r) =>
          r.url().endsWith('/api/catalogs/branches') && r.request().method() === 'GET' && r.ok(),
      ),
      enable.click(),
    ]);
    await enable.waitFor({ state: 'hidden' });
    assert.equal(
      (
        await demo.db
          .prepare(
            "SELECT supports_vehicle_details enabled FROM insurance_branches WHERE id='traffic-test'",
          )
          .first()
      ).enabled,
      1,
    );
    assert.deepEqual(await read(other), before);
    console.log(
      'RENEWAL_OPERATIONS PASS policy cancellation, staff and owner, mobile and desktop, sibling, history and snapshots',
    );
  } else if (process.argv.includes('--registration')) {
    for (const [index, width] of [
      [1, 320],
      [0, 1440],
      [2, 390],
    ]) {
      stage = 'registration-' + index;
      const actor = index === 1 ? page : await browser.newPage({ ignoreHTTPSErrors: true });
      actor.setDefaultTimeout(15000);
      if (index !== 1) {
        await actor.goto(origin);
        await actor.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[index].email);
        await actor.getByLabel('Şifre', { exact: true }).fill(passwords[index]);
        await actor.getByRole('button', { name: 'Giriş Yap' }).click();
        await actor.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
      }
      await actor.setViewportSize({ width, height: 880 });
      const secret = String(index + 3).repeat(11);
      let leaks = 0,
        catalogs = 0;
      actor.on('request', (req) => {
        if (req.url().includes(secret)) leaks++;
        if (req.url().endsWith('/api/catalogs/insurers')) catalogs++;
      });
      await actor.goto(origin + '/customers/new');
      const form = actor.getByRole('form', { name: 'Yeni müşteri oluşturma' });
      const field = (name) => form.getByLabel(name, { exact: true });
      const name = 'Deneme' + index;
      await field('Ad').fill(name);
      await field('Soyad').fill('Kayıt');
      await field('Doğum tarihi').fill('2000-02-29');
      assert.equal(await field('Sigorta şirketi').count(), 0);
      assert.equal(await form.getByLabel(/Şirket müşteri no/).count(), 0);
      const id = field('T.C. kimlik no');
      if (index === 2) assert.equal(await id.count(), 0);
      else {
        await id.fill(secret);
        await actor.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('blur')));
        assert.ok(!(await id.inputValue()).includes(secret));
        await id.focus();
        assert.ok((await id.inputValue()) === secret);
        await field('Doğum tarihi').focus();
        assert.ok(!(await id.inputValue()).includes(secret));
        assert.ok(
          await id.evaluate(
            (el) =>
              el.closest('fieldset') ===
              globalThis.document.querySelector('#new-birthDate').closest('fieldset'),
          ),
        );
      }
      assert.ok(
        await actor.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
      );
      await actor.screenshot({ path: 'dist/customer-create-' + width + '.png', fullPage: true });
      assert.equal(catalogs, 0);
      let originalRequest;
      if (index === 0)
        await actor.route(
          '**/api/customers',
          async (route) => {
            originalRequest = route.request();
            const accepted = await route.fetch();
            assert.equal(accepted.status(), 201);
            await route.abort('failed');
          },
          { times: 1 },
        );
      const result = actor.waitForResponse(
        (res) => res.url().endsWith('/api/customers') && res.request().method() === 'POST',
      );
      await form
        .getByRole('button', {
          name: index === 1 ? 'Kaydet ve poliçe ekle' : 'Müşteriyi kaydet',
          exact: true,
        })
        .click();
      if (index === 0)
        await actor.getByRole('button', { name: 'Aynı kaydı güvenle yeniden dene' }).click();
      const response = await result;
      assert.equal(response.status(), 201);
      if (index === 0) {
        assert.ok(originalRequest.postData() === response.request().postData());
        assert.ok(
          originalRequest.headers()['idempotency-key'] ===
            response.request().headers()['idempotency-key'],
        );
      }
      const payload = response.request().postDataJSON();
      assert.equal('insurerNumber' in payload, false);
      assert.ok(index === 2 ? !('nationalId' in payload) : payload.nationalId === secret);
      const body = await response.json();
      assert.ok(!JSON.stringify(body).includes(secret));
      assert.equal(body.data.identityMasked, index === 2 ? null : '***');
      assert.equal(body.data.birthDate, '2000-02-29');
      if (index === 1) {
        await actor.waitForURL('**/policies/new?customerId=*');
        await actor.locator('#contract-insurerId').waitFor();
        assert.equal(await actor.locator('#contract-insurerId').inputValue(), 'demo-insurer');
      } else await actor.getByRole('heading', { name: name + ' Kayıt', exact: true }).waitFor();
      assert.equal(leaks, 0);
      assert.ok(
        await actor.evaluate(
          (v) =>
            !JSON.stringify(globalThis.history.state).includes(v) &&
            !globalThis.document.body.innerText.includes(v),
          secret,
        ),
      );
      if (index === 0) {
        stage = 'company-registration';
        await actor.goto(origin + '/customers/new');
        await field('Müşteri türü').selectOption('COMPANY');
        assert.equal(await id.count(), 0);
        assert.equal(await field('Doğum tarihi').count(), 0);
        await field('Şirket unvanı').fill('Sentetik Firma');
        await field('Vergi no (zorunlu)').fill('0'.repeat(10));
        await form.getByRole('button', { name: 'Müşteriyi kaydet', exact: true }).click();
        await actor.getByRole('heading', { name: 'Sentetik Firma', exact: true }).waitFor();
      }
      if (index !== 1) await actor.close();
      console.info('REGISTRATION PASS role', index, 'width', width);
    }
  } else if (process.argv.includes('--finance')) {
    stage = 'finance-policy';
    await demo.db
      .prepare(
        "UPDATE payment_methods SET code='OPEN_TERM',name='Açık vade' WHERE id='demo-payment'",
      )
      .run();
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const link = (name) => page.getByRole('link', { name, exact: true });
    const balance = async (text) => {
      await page
        .locator('.finance-record:visible .finance-balance-key dd')
        .filter({ hasText: text })
        .waitFor();
      assert(await noOverflow());
    };
    await page.goto(origin + '/finance');
    await btn('Açık Vadeler').waitFor();
    assert.equal(
      await page.getByRole('group', { name: 'Tahsilat bölümleri' }).getByRole('button').count(),
      2,
    );
    assert.equal(await btn('Kontrol gerekenler').count(), 0);
    await page.locator('.finance-movement').filter({ hasText: 'TEST-QUICK' }).waitFor();
    await page.goto(origin + '/policies/quick-policy');
    await btn('Sonra tamamla').click();
    await page.getByText('Açık Vadeler’de borç doğrulaması bekliyor.').waitFor();
    await link('Borç ve ilk ödeme').click();
    stage = 'finance-first-search';
    await page.locator('input[name="first"]').waitFor();
    await btn('Vazgeç').click();
    await page.goto(origin + '/finance');
    await page.setViewportSize({ width: 360, height: 820 });
    assert.equal(await btn('Bugün vadeli').count(), 0);
    await page.locator('input[name=q]').fill('Kuru');
    const match = page
      .locator('.finance-matches .finance-movement')
      .filter({ hasText: 'TEST-QUICK' });
    await match.getByText('Borç kaydı yok').waitFor();
    assert(await noOverflow());
    assert(!page.url().includes('Kuru'));
    await page.screenshot({ path: 'dist/finance-match-phone.png', fullPage: true });
    await match.getByRole('button', { name: 'Borcu doğrula' }).click();
    await page.setViewportSize({ width: 1280, height: 850 });
    stage = 'finance-create';
    assert.equal(await page.locator('input[name="amount"]').inputValue(), '12000,00');
    await page.locator('input[name="first"]').fill('5000');
    await page.locator('select[name="method"]').selectOption('CASH');
    await page.locator('input[name="date"]').fill(date(30));
    await page.getByLabel('Borcu ve ilk tahsilatı onaylıyorum').check();
    await btn('Borcu ve tahsilatı kaydet').click();
    await balance('7.000,00');
    stage = 'finance-early';
    await btn('Sıradaki ödeme').click();
    await page.locator('input[name=q]').waitFor();
    assert.equal(await page.locator('input[name=q]').inputValue(), '');
    await page.locator('input[name=q]').fill('ntet');
    await btn('Aramayı temizle').click();
    assert.equal(await page.locator('input[name=q]').inputValue(), '');
    await page.locator('input[name=q]').fill('ntet');
    await page.locator('.finance-table').filter({ hasText: 'TEST-QUICK' }).waitFor();
    await page.locator('.finance-sums strong').filter({ hasText: '7.000,00' }).waitFor();
    await page.screenshot({ path: 'dist/finance-desktop.png' });
    await page.setViewportSize({ width: 320, height: 820 });
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/finance-phone.png', fullPage: true });
    await btn('Ödeme ekle').click();
    const pay = async (amount, expected) => {
      await page.locator('input[name="amount"]').fill(amount);
      assert(await noOverflow());
      if (amount === '3000') {
        await page.screenshot({ path: 'dist/finance-edit-before.png', fullPage: true });
        await page.locator('.payment-due summary').click();
        await page.getByLabel(/Yeni vade/).fill(date(45));
        await page.screenshot({ path: 'dist/finance-edit-mobile.png', fullPage: true });
      }
      await page.getByLabel('Bu tutarı acentenin aldığını onaylıyorum').check();
      await btn('Tahsilatı kaydet').click();
      await balance(expected);
    };
    stage = 'finance-second';
    await page.locator('select[name="method"]').selectOption('CARD');
    await pay('3000', '4.000,00');
    assert.equal(
      (
        await demo.db
          .prepare(
            "SELECT due_date due FROM finance_receivables WHERE policy_id='quick-policy' AND status='ACTIVE'",
          )
          .first()
      ).due,
      date(45),
    );
    await link('Müşteri kartı').click();
    stage = 'finance-customer';
    await link('Ödeme ekle').click();
    await btn('Tamamını aldım').click();
    assert.equal(await page.locator('input[name="amount"]').inputValue(), '4000,00');
    assert.equal(await page.locator('select[name="method"]').inputValue(), '');
    await page.locator('select[name="method"]').selectOption('BANK');
    await pay('4000,00', '0,00');
    await page.getByText('Tahsil edildi', { exact: true }).first().waitFor();
    assert.equal(await btn('Hatalı kaydı düzelt').count(), 0);
    await page.goto(origin + '/finance');
    await btn('Ödenenler').click();
    await page.locator('input[name=q]').fill('kuru');
    await page.locator('.finance-sums strong').filter({ hasText: '12.000,00' }).waitFor();
    assert.equal(await btn('Ödeme ekle').count(), 0);
    await btn('Detayı aç').click();
    await page.locator('.finance-history li').nth(2).waitFor();
    assert.equal(await page.locator('.finance-history').first().locator('li').count(), 3);
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/finance-activity.png', fullPage: true });
    let ownerPage;
    for (const index of [2, 0]) {
      stage = 'finance-role-' + index;
      const actor = await browser.newPage({
        ignoreHTTPSErrors: true,
        viewport: { width: 1280, height: 840 },
      });
      actor.setDefaultTimeout(15000);
      await actor.goto(origin);
      await actor.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[index].email);
      await actor.getByLabel('Şifre', { exact: true }).fill(passwords[index]);
      await actor.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
      await actor.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
      await actor.goto(origin + '/finance');
      if (index === 2) {
        await actor.getByText('Erişim izni gerekli', { exact: true }).waitFor();
        assert.equal(await actor.getByText('Sentetik Kurum').count(), 0);
      } else {
        await actor.getByRole('button', { name: 'Ödenenler' }).click();
        await actor.getByRole('button', { name: 'Detayı aç' }).click();
        await actor.locator('.finance-history').filter({ hasText: 'Ahmet' }).waitFor();
        stage = 'finance-owner-reverse';
        await actor.setViewportSize({ width: 360, height: 840 });
        await actor.getByRole('button', { name: 'Hatalı kaydı düzelt' }).first().click();
        await actor.getByLabel('Düzeltme nedeni *').selectOption('DATA_ERROR');
        await actor.getByLabel('Düzeltmeyi ve nedenini onaylıyorum').check();
        await actor.getByRole('button', { name: 'Ters kaydı oluştur' }).click();
        await actor
          .locator('.finance-record .finance-balance-key dd')
          .filter({ hasText: '4.000,00' })
          .waitFor();
        await actor.getByText('Diğer işlemler', { exact: true }).click();
        await actor.getByRole('button', { name: 'Alacağı veya vadeyi düzelt' }).click();
        await actor.locator('input[name="date"]').fill('');
        await actor.locator('select[name="reason"]').selectOption('DUE_DATE_CHANGED');
        await actor.getByLabel('Düzeltmeyi ve nedenini onaylıyorum').check();
        await actor.getByRole('button', { name: 'Düzeltmeyi kaydet' }).click();
        await actor
          .locator('.finance-record .finance-balance dd')
          .filter({ hasText: 'Vade belirlenmedi' })
          .waitFor();
      }
      if (index === 0) ownerPage = actor;
      else await actor.close();
    }
    assert.equal((await demo.db.prepare('SELECT COUNT(*) n FROM finance_entries').first()).n, 4);
    assert.deepEqual(
      (
        await demo.db
          .prepare("SELECT method FROM finance_entries WHERE kind='PAYMENT' ORDER BY amount_minor")
          .all()
      ).results.map((r) => r.method),
      ['CARD', 'BANK', 'CASH'],
    );
    stage = 'finance-undated';
    await page.goto(origin + '/finance');
    await page.locator('input[name=q]').fill('Sentetik Kurum');
    const seen = page.waitForRequest((req) => req.url().includes('/api/finance/search'));
    await btn('Ara').click();
    const privateSearch = await seen;
    assert.equal(privateSearch.method(), 'POST');
    assert(!privateSearch.url().includes('Sentetik'));
    assert(!page.url().includes('Sentetik'));
    await page
      .locator('.finance-table')
      .filter({ hasText: 'Sentetik Kurum' })
      .filter({ hasText: 'Belirlenmedi' })
      .waitFor();
    assert.equal(await btn('Gecikenler').count(), 0);
    stage = 'finance-duplicate';
    await btn('Ödeme ekle').click();
    await page.locator('input[name="amount"]').fill('3000');
    await page.locator('select[name="method"]').selectOption('CARD');
    await page.getByLabel('Bu tutarı acentenin aldığını onaylıyorum').check();
    await btn('Tahsilatı kaydet').click();
    await btn('Mevcut kaydı gör').waitFor();
    assert(await noOverflow());
    await btn('Mevcut kaydı gör').click();
    await balance('4.000,00');
    assert.equal((await demo.db.prepare('SELECT COUNT(*) n FROM finance_entries').first()).n, 4);
    stage = 'finance-owner-review';
    await demo.db
      .prepare(
        "UPDATE policies SET gross_premium_minor=800000,version=version+1 WHERE id='quick-policy'",
      )
      .run();
    await ownerPage.goto(origin + '/finance');
    const ownerBtn = (name) => ownerPage.getByRole('button', { name, exact: true });
    await ownerPage.locator('.finance-table').getByText('Prim kontrolü').waitFor();
    assert.equal(await ownerBtn('Ödeme ekle').count(), 0);
    await ownerBtn('Detayı aç').click();
    await ownerBtn('Borcu kesinleştir').click();
    await ownerPage.locator('input[name="amount"]').fill('8000');
    await ownerPage.locator('select[name="reason"]').selectOption('CUSTOMER_AGREED');
    await ownerPage.getByLabel('Düzeltmeyi ve nedenini onaylıyorum').check();
    await ownerBtn('Düzeltmeyi kaydet').click();
    await ownerPage
      .locator('.finance-record:visible .finance-balance-key dd')
      .filter({ hasText: /^0,00/ })
      .waitFor();
    await ownerPage.goto(origin + '/finance');
    await ownerBtn('Ödenenler').click();
    await ownerPage.locator('.finance-sums strong').filter({ hasText: '8.000,00' }).waitFor();
    await ownerBtn('Detayı aç').click();
    await ownerPage.locator('.finance-history li').nth(3).waitFor();
    assert.equal(await ownerPage.locator('.finance-history').first().locator('li').count(), 4);
    stage = 'finance-new-policy';
    await ownerPage.setViewportSize({ width: 1440, height: 900 });
    for (const [actor, number, first] of [
      [page, 'INLINE-MOBILE', '250,40'],
      [ownerPage, 'INLINE-OWNER', ''],
    ]) {
      await actor.goto(origin + '/policies/new?customerId=quick-company');
      await actor.locator('#contract-insurerId').selectOption('demo-insurer');
      await actor.locator('#contract-branchId').selectOption('demo-branch');
      await actor.locator('#contract-policyNumber').fill(number);
      await actor.locator('#contract-grossPremium').fill('1.500,45');
      await actor.locator('#contract-paymentMethodId').selectOption('demo-payment');
      const box = actor.locator('#policy-finance-fields');
      await box.getByText('Prim tutarını borç olarak kaydet').waitFor();
      const input = box.getByLabel(/^İlk ödeme/);
      const save = actor.getByRole('button', { name: /^Poliçe ve (borcu|ödemeyi) kaydet$/ });
      if (first) {
        await input.fill('1501');
        await save.click();
        await box.getByText(/brüt primi geçemez/).waitFor();
        await box.getByRole('button', { name: 'Tamamını aldım' }).click();
        assert.equal(await input.inputValue(), '1500,45');
        await input.fill(first);
        await save.click();
        await box.getByText(/nasıl aldığınızı seçin/).waitFor();
        await box.getByLabel('Nasıl alındı?').selectOption('BANK');
        await box.getByLabel(/Sıradaki ödeme/).fill(date(60));
        assert(await noOverflow());
      }
      assert.equal(
        await save.textContent(),
        first ? 'Poliçe ve ödemeyi kaydet' : 'Poliçe ve borcu kaydet',
      );
      await box.screenshot({ path: 'dist/' + number + '.png' });
      let original;
      if (first)
        await actor.route(
          '**/api/policies',
          async (route) => {
            original = route.request();
            const delivered = await route.fetch();
            assert.equal(delivered.status(), 201);
            await route.abort('failed');
          },
          { times: 1 },
        );
      await save.click();
      if (first) {
        const retry = actor.waitForRequest(
          (req) => req.url().endsWith('/api/policies') && req.method() === 'POST',
        );
        await actor.getByRole('button', { name: 'Aynı işlemi yeniden dene' }).click();
        const resent = await retry;
        assert.equal(resent.headers()['idempotency-key'], original.headers()['idempotency-key']);
        assert.equal(resent.postData(), original.postData());
      }
      await actor.getByRole('heading', { name: number, exact: true }).waitFor();
      const summary = actor.getByRole('region', { name: 'Borç ve tahsilat' });
      await summary.getByText(first ? '1.250,05 ₺' : '1.500,45 ₺').waitFor();
      if (first) await summary.getByText(/Sıradaki ödeme/).waitFor();
      const rows = await demo.db
        .prepare(
          'SELECT r.amount_minor,e.amount_minor paid FROM finance_receivables r JOIN policies p ON p.id=r.policy_id LEFT JOIN finance_entries e ON e.receivable_id=r.id WHERE p.policy_number=?',
        )
        .bind(number)
        .all();
      assert.deepEqual(rows.results, [{ amount_minor: 150045, paid: first ? 25040 : null }]);
    }
    await ownerPage.close();
    console.info(
      'FINANCE PASS employee, owner, unauthorized member, policy, installments, early, customer, reversal, undated, initial payment and lost response retry, 320 and 1440',
    );
  } else if (process.argv.includes('--tracking')) {
    stage = 'external-tracking';
    await seedRenewalMatrix();
    const btn = (name) => page.getByRole('button', { name, exact: true });
    await page.setViewportSize({ width: 375, height: 844 });
    await page.goto(origin + '/customers/new');
    await page.getByLabel('Ad', { exact: true }).fill('Vade');
    await page.getByLabel('Soyad', { exact: true }).fill('Denemesi');
    await btn('Kaydet ve vade takibi ekle').click();
    const form = page.locator('.tracking-form');
    await form.waitFor();
    await form.getByLabel('Branş').selectOption('renew-home');
    await form.getByLabel('Poliçenin bitiş tarihi').fill(date(4));
    await form.getByLabel(/Ayırt edici/).fill('Yazlık ev');
    await form.locator('summary').click();
    await form.getByLabel(/Sigorta şirketi/).selectOption('company-2');
    await form.getByText(/Bugün Yenilemeler/).waitFor();
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/tracking-mobile.png' });
    await btn('Takibi kaydet').click();
    await page.getByText(/Takip kaydedildi/).waitFor();
    const panel = page.getByRole('region', { name: 'Vade takipleri' });
    await panel.getByText(/Yazlık ev/).waitFor();
    await btn('Vade takibi ekle').click();
    await form.getByLabel('Branş').selectOption('renew-home');
    await form.getByLabel(/Vade belli değil/).check();
    await form.getByLabel('Aranacak tarih').fill(date(350));
    await form.getByLabel(/Ayırt edici/).fill('Diğer ev');
    await btn('Takibi kaydet').click();
    await panel.getByText(/Diğer ev/).waitFor();
    stage = 'renewal-inbox';
    await page.goto(origin + '/renewals');
    const inbox = page.getByRole('table', { name: 'Yenileme kayıtları' });
    const summer = inbox.getByRole('row').filter({ hasText: 'Yazlık ev' });
    await summer.waitFor();
    await summer.getByRole('button', { name: 'Tarihi düzelt' }).click();
    await page.getByLabel('Poliçenin bitiş tarihi').fill(date(6));
    assert(await noOverflow());
    await btn('Tarihi kaydet').click();
    await summer.locator('time[datetime="' + date(6) + '"]').waitFor();
    assert.equal(await inbox.getByText(/Diğer ev/).count(), 0);
    assert.equal(await page.getByText('Takibi aç', { exact: true }).count(), 0);
    assert((await inbox.getByRole('link', { name: 'Yenile', exact: true }).count()) > 0);
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/tracking-list.png' });
    await page.setViewportSize({ width: 1366, height: 850 });
    await inbox.evaluate(async (table) => {
      await Promise.all(
        table.ownerDocument
          .getAnimations()
          .filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/inbox-desktop.png', animations: 'disabled' });
    const lookup = page.getByRole('searchbox', { name: /Ad, telefon/ });
    await lookup.fill('Vade');
    await inbox.getByText(/Diğer ev/).waitFor();
    assert.equal(await inbox.getByRole('row').filter({ hasText: 'Vade Denemesi' }).count(), 2);
    await btn('Listeye dön').click();
    await summer.waitFor();
    await page.goto(origin + '/renewals?view=PORTFOLIO');
    await panel.getByText(/Diğer ev/).waitFor();
    assert.equal(await panel.getByRole('link', { name: 'Takibi aç' }).count(), 2);
    assert.equal(await page.locator('.renewal-empty:visible').count(), 0);
    assert.equal(await page.locator('.renewal-table-wrapper:visible').count(), 0);
    await page.screenshot({ path: 'dist/tracking-portfolio.png' });
    await page.goto(origin + '/renewals');
    stage = 'tracking-issue';
    await summer.getByRole('link', { name: 'Poliçe ekle' }).click();
    const issue = page.locator('.issue-policy-form:visible');
    await issue.getByLabel(/^Poliçe numarası/).fill('VAD-TAK-100');
    assert.equal(await issue.getByLabel(/Kayıtlı teklif/).count(), 0);
    assert.equal(await issue.getByLabel(/^Branş/).inputValue(), 'renew-home');
    assert.equal(await issue.getByLabel(/^Başlangıç tarihi/).inputValue(), date(6));
    await issue.getByLabel(/^Brüt prim/).fill('2350');
    await issue.getByLabel(/^Ödeme yöntemi/).selectOption('demo-payment');
    await issue.getByLabel('Borç ve ilk ödeme ekle').check();
    await issue.getByRole('button', { name: 'Tamamını aldım' }).click();
    await issue.getByRole('button', { name: 'Devam et', exact: true }).click();
    await issue.getByRole('button', { name: 'Poliçe ve ödemeyi kaydet', exact: true }).click();
    await page
      .getByText('Poliçe kaydı doğrulandı ve takip kapatıldı.', { exact: true })
      .first()
      .waitFor();
    assert.deepEqual(
      (
        await demo.db
          .prepare(
            "SELECT e.amount_minor paid FROM finance_receivables r JOIN policies p ON p.id=r.policy_id JOIN finance_entries e ON e.receivable_id=r.id WHERE p.policy_number='VAD-TAK-100'",
          )
          .all()
      ).results,
      [{ paid: 235000 }],
    );
    await page.goto(origin + '/renewals?view=PORTFOLIO');
    await panel.getByText(/Diğer ev/).waitFor();
    assert.equal(await panel.getByText(/Yazlık ev/).count(), 0);
    stage = 'tracking-next-year';
    await page.goto(origin + '/renewals');
    await lookup.fill('Denemesi');
    await inbox
      .getByRole('row')
      .filter({ hasText: 'Diğer ev' })
      .getByRole('link', { name: 'Yenilenmedi' })
      .click();
    const loss = page.locator('.sales-loss form:visible');
    await loss.getByText(/Tahmini vade/).waitFor();
    assert.equal(await loss.locator('select').count(), 0);
    await loss.getByRole('button', { name: 'Yenilenmedi olarak kaydet' }).click();
    await page
      .getByText(/Yenilenmedi. Sonraki vade/)
      .first()
      .waitFor();
    assert.equal(new globalThis.URL(page.url()).pathname, '/renewals');
    await page.goto(origin + '/renewals?view=PORTFOLIO');
    await panel.getByText(/Diğer ev/).waitFor();
    assert.equal(await panel.getByRole('link', { name: 'Takibi aç' }).count(), 1);
    const anniversary = new Date(date(350) + 'T00:00:00Z');
    const month = anniversary.getUTCMonth();
    anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
    if (month !== anniversary.getUTCMonth()) anniversary.setUTCDate(0);
    assert.equal(
      await panel.locator('time').getAttribute('datetime'),
      anniversary.toISOString().slice(0, 10),
    );
    stage = 'quick-renewal-loss';
    await page.setViewportSize({ width: 360, height: 840 });
    await page.goto(origin + '/renewals');
    const overdue = inbox.getByRole('row').filter({ hasText: 'TEST-QUICK' });
    await overdue.getByRole('link', { name: 'Yenilenmedi' }).click();
    const simple = page.getByRole('form', { name: 'LOST sonuçlandırma' });
    await simple.getByText(/Tahmini vade/).waitFor();
    const backToInbox = page.getByRole('button', { name: 'Yenilemelere dön', exact: true });
    assert.equal(await page.getByRole('link', { name: 'Yenilemelere dön' }).count(), 0);
    assert(
      await simple
        .getByRole('button', { name: 'Yenilenmedi olarak kaydet' })
        .evaluate((el) => el.getBoundingClientRect().bottom <= globalThis.innerHeight),
    );
    await backToInbox.click();
    await overdue.waitFor();
    await overdue.getByRole('link', { name: 'Yenilenmedi' }).click();
    await simple.getByText(/Tahmini vade/).waitFor();
    await simple.getByLabel(/Sonraki vade/).fill(date(95));
    await backToInbox.click();
    await page.getByRole('button', { name: 'Forma dön', exact: true }).click();
    assert.equal(await simple.getByLabel(/Sonraki vade/).inputValue(), date(95));
    assert.equal(await simple.locator('select').count(), 0);
    await simple.getByRole('checkbox').check();
    await simple.getByText(/gelecek yıl takip açılmayacak/).waitFor();
    await simple.getByRole('checkbox').uncheck();
    await simple.getByLabel(/Sonraki vade/).fill(date(90));
    await simple.getByText(/itibarıyla/).waitFor();
    assert(await noOverflow());
    await page.screenshot({ path: 'dist/inbox-quick.png' });
    await simple.getByRole('button', { name: 'Yenilenmedi olarak kaydet' }).click();
    await page.getByText(/Yenilenmedi sonucu kaydedildi.*Sonraki dönem/).waitFor();
    await page.goto(origin + '/renewals');
    await inbox.waitFor();
    assert.equal(await overdue.count(), 0);
    await lookup.fill('TEST-QUICK');
    await overdue.locator('time[datetime="' + date(90) + '"]').waitFor();
    assert.equal(await overdue.count(), 1);
    console.info(
      'TRACKING PASS registration, two risks, current vs future, direct policy and next year followup',
    );
  } else if (process.argv.includes('--handoff')) {
    const { scenarios, originId } = await seedRenewalMatrix();
    stage = 'agency-handoff';
    const { checkHandoff } = await import('./agency-handoff.mjs');
    await checkHandoff({ browser, app, passwords, origin, db: demo.db, date, scenarios, originId });
  } else if (process.argv.includes('--two-staff') || process.argv.includes('--presence')) {
    const { scenarios, originId } = await seedRenewalMatrix();
    stage = 'two-staff';
    const { checkTwoStaff } = await import('./two-staff.mjs');
    await checkTwoStaff({
      presenceOnly: process.argv.includes('--presence'),
      browser,
      page,
      app,
      passwords,
      origin,
      db: demo.db,
      date,
      scenarios,
      originId,
    });
  } else if (process.argv.includes('--renew')) {
    const { scenarios, originId, evidence } = await seedRenewalMatrix();
    stage = 'vehicle-review-setup';
    const car = scenarios[1],
      otherCar = scenarios[3];
    const unchanged = async () =>
      (
        await demo.db
          .prepare(
            "SELECT t.id,t.status,t.version,r.id AS renewal,r.state,r.version AS renewal_version FROM tasks t JOIN renewal_opportunities r ON r.id=t.renewal_id WHERE t.customer_id='renew-multi' ORDER BY t.id",
          )
          .all()
      ).results;
    const beforeRepair = await unchanged();
    assert.equal(beforeRepair.length, 3);
    await demo.db
      .prepare('DELETE FROM policy_vehicle_snapshots WHERE policy_id=?')
      .bind(originId(otherCar, 'policy'))
      .run();
    await demo.db
      .prepare('UPDATE customer_vehicles SET details_json=?,version=version+1 WHERE id=?')
      .bind(
        JSON.stringify({ plate: car.plate, brand: 'Örnek', model: 'Yeni kayıt' }),
        originId(car, 'vehicle'),
      )
      .run();
    const repair = async (entry, width) => {
      stage = 'vehicle-review-' + entry.id;
      const section = page.getByRole('region', { name: 'Poliçenin aracı' });
      const picker = section.getByRole('combobox');
      await picker.selectOption(originId(entry, 'vehicle'));
      await section.locator('form strong').filter({ hasText: entry.plate }).waitFor();
      assert.equal(await noOverflow(), true);
      await page.screenshot({
        path: evidence + '/kontrol-' + width + '.png',
        fullPage: true,
        animations: 'disabled',
      });
      await section.getByRole('button', { name: 'Poliçenin aracını kaydet' }).click();
      await section.getByText('Araç bilgisi kaydedildi ve güncel kayıt doğrulandı.').waitFor();
      assert.deepEqual(await unchanged(), beforeRepair);
    };
    await page.goto(origin + '/policies');
    await page.getByRole('button', { name: 'Araç kontrolü', exact: true }).click();
    const policyRow = (entry) => page.getByRole('row').filter({ hasText: entry.old });
    await policyRow(car).getByRole('link', { name: 'Araç bilgisi değişti' }).waitFor();
    await policyRow(otherCar).getByRole('link', { name: 'Araç bağlı değil' }).waitFor();
    assert.equal(await policyRow(scenarios[2]).count(), 0);
    await page.screenshot({
      path: evidence + '/kontrol-listesi.png',
      fullPage: true,
      animations: 'disabled',
    });
    await policyRow(car).getByRole('link', { name: 'Araç bilgisi değişti' }).click();
    await repair(car, 1440);
    await page.getByRole('link', { name: 'Poliçe listesine dön' }).click();
    await policyRow(otherCar).waitFor();
    assert.equal(await policyRow(car).count(), 0);
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(origin + '/renewals/' + originId(otherCar, 'renewal'));
    await page.getByRole('link', { name: 'Araç bağlantısını kontrol et' }).click();
    await repair(otherCar, 320);
    await page.getByRole('link', { name: 'Yenilemeye dön' }).click();
    await page.getByText(otherCar.plate, { exact: false }).first().waitFor();
    assert.equal(await noOverflow(), true);
    await page.screenshot({ path: evidence + '/kontrol-donus.png', animations: 'disabled' });
    assert.equal(await page.getByRole('link', { name: 'Araç bağlantısını kontrol et' }).count(), 0);
    console.info(
      'RENEWAL_OPERATIONS PASS changed and missing vehicles corrected without changing any of three tasks or renewals',
    );
    const renewBrowser = async (entry, fromList) => {
      stage = 'renew-' + entry.id;
      await page.setViewportSize({ width: entry.width, height: 900 });
      await page.goto(origin + '/renewals');
      if (!fromList) await page.goto(origin + '/renewals?view=OPEN');
      const row = page.getByRole('row').filter({ hasText: entry.old });
      if (entry.plate) await row.getByText(entry.plate).waitFor();
      if (entry.id === 'single') {
        for (const e of scenarios.slice(1))
          await page.getByRole('row').filter({ hasText: e.old }).waitFor();
        await page.screenshot({
          path: evidence + '/liste.png',
          fullPage: true,
          animations: 'disabled',
        });
      }
      if (entry.id === 'multi-auto') {
        const other = page.getByRole('row').filter({ hasText: scenarios[3].plate });
        await other.waitFor();
        const search = page.getByRole('searchbox', {
          name: /telefon, plaka veya poliçe/,
        });
        await search.fill('34aaa111');
        await search.press('Enter');
        await other.waitFor({ state: 'hidden' });
        await row.getByText(entry.plate).waitFor();
      }
      const menuButton = fromList
        ? row.getByRole('link', { name: 'Yenile', exact: true })
        : row.getByRole('button', { name: 'İşlem', exact: true });
      await menuButton.scrollIntoViewIfNeeded();
      assert.equal(await row.getByRole('link', { name: 'Teklifler' }).count(), 0);
      await row
        .getByRole('link', { name: fromList ? 'Yenile' : 'Görüşmeyi aç', exact: true })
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
      assert.equal(await form.getByLabel('Poliçe numarası').inputValue(), entry.old);
      assert.equal(await form.getByLabel('Kayıtlı teklif').count(), 0);
      assert.equal(await form.getByLabel('Branş', { exact: false }).inputValue(), entry.branch);
      assert.equal(
        await form.getByLabel('Sigorta şirketi', { exact: false }).inputValue(),
        'demo-insurer',
      );
      assert.equal(await form.getByLabel('Ürün', { exact: true }).count(), 0);
      assert.equal(await noOverflow(), true);
      await form.getByLabel('Poliçe numarası', { exact: false }).fill(entry.old + '-YENI');
      await form.getByLabel('Başlangıç tarihi', { exact: false }).fill(date(entry.days));
      await form.getByLabel('Bitiş tarihi', { exact: false }).fill(date(365 + entry.days));
      await form.getByLabel('Brüt prim', { exact: false }).fill('1500,50');
      await form.getByLabel('Ödeme yöntemi', { exact: false }).selectOption('demo-payment');
      await form.getByLabel('Borç ve ilk ödeme ekle').check();
      await form.getByLabel(/^İlk ödeme/).fill('500,45');
      await form.getByLabel('Nasıl alındı?').selectOption('CARD');
      assert(await noOverflow());
      await form.getByRole('button', { name: 'Devam et', exact: true }).click();
      await form.getByText(/1\.000,05/).waitFor();
      if (entry.plate) {
        await form.getByText(entry.plate, { exact: true }).waitFor();
        await form.getByRole('button', { name: 'Poliçe ve ödemeyi kaydet', exact: true }).waitFor();
        await form.screenshot({ path: evidence + '/' + entry.id + '.png' });
      }
      await form.getByRole('button', { name: 'Poliçe ve ödemeyi kaydet', exact: true }).click();
      await page.getByText(/Yeni poliçe kaydedildi/).waitFor();
      const receipt = page.getByRole('region', { name: 'Kaydedilen poliçe' });
      await receipt.getByText(entry.old + '-YENI', { exact: true }).waitFor({ timeout: 8000 });
      if (entry.plate) {
        await receipt.getByText(entry.plate, { exact: true }).waitFor();
        await receipt.screenshot({ path: evidence + '/' + entry.id + '-sonuc.png' });
        const vehicle = await demo.db
          .prepare(
            "SELECT v.vehicle_id FROM renewal_policy_links l JOIN policy_vehicle_snapshots v ON v.policy_id=l.new_policy_id WHERE l.renewal_id=? AND l.status='ACTIVE'",
          )
          .bind(originId(entry, 'renewal'))
          .first();
        assert.equal(vehicle.vehicle_id, originId(entry, 'vehicle'));
      }
      await receipt.locator('time[datetime="' + date(365 + entry.days) + '"]').waitFor();
      await receipt.locator('time[datetime="' + date(335 + entry.days) + '"]').waitFor();
      assert.equal(
        await receipt.getByRole('link', { name: 'Müşteri kartı' }).getAttribute('href'),
        '/customers/' + entry.customer + '?section=policies',
      );
      assert.equal(await noOverflow(), true);
      page.off('request', recordWon);
      assert.equal(new globalThis.URL(page.url()).pathname, '/renewals');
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
      assert.equal(wonPost.body.result.policy.finance.initial.amount, '500.45');
      await page
        .locator('.finance-inline')
        .getByText(/1\.000,05/)
        .waitFor();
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
    await earlyRow.getByText(/tarihinde açılır/).waitFor();
    assert.equal(await earlyRow.getByRole('link', { name: 'Yenile', exact: true }).count(), 0);
    await earlyRow.getByRole('link', { name: 'Poliçeyi gör' }).click();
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
    await page.goto(origin + '/customers/renew-multi?section=sales');
    const offerLink = (entry) =>
      page.getByRole('link').filter({ hasText: entry.old }).filter({ hasText: 'Teklifleri aç' });
    for (const entry of scenarios.slice(1)) {
      await offerLink(entry).waitFor();
      if (entry.plate) assert.ok((await offerLink(entry).innerText()).includes(entry.plate));
    }
    await renewBrowser(scenarios[1], false);
    await page.goto(origin + '/customers/renew-multi?section=sales');
    await offerLink(scenarios[3]).waitFor();
    await offerLink(multiHome).waitFor();
    assert.equal(await offerLink(scenarios[1]).count(), 0);
    await page.goto(origin + '/customers/renew-multi?section=policies');
    for (const entry of [scenarios[1], scenarios[3]]) {
      const renewalLink = page.locator('a[href="/renewals/' + originId(entry, 'renewal') + '"]');
      await renewalLink.filter({ hasText: entry.plate }).first().waitFor();
    }
    for (const other of scenarios.slice(2)) {
      assert.deepEqual(
        await demo.db
          .prepare(
            'SELECT r.state,t.status FROM renewal_opportunities r JOIN tasks t ON r.id=t.renewal_id WHERE r.id=? AND t.id=?',
          )
          .bind(originId(other, 'renewal'), originId(other, 'task'))
          .first(),
        { state: 'CONTACT_PENDING', status: other === multiHome ? 'COMPLETED' : 'OPEN' },
      );
    }
    await renewBrowser(scenarios[3], true);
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
    stage = 'customer-renewals-page-two';
    // The completed matrix rows sort before the new rows by id. They must not consume the open page.
    const batch = [];
    for (let i = 1; i <= 21; i++) {
      const suffix = String(i).padStart(2, '0');
      const policy = 'page-policy-' + suffix;
      batch.push(
        demo.db
          .prepare(
            `INSERT INTO policies
        (id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
        SELECT ?,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,?,?,start_date,end_date,gross_premium_minor,currency FROM policies WHERE id=?`,
          )
          .bind(policy, 'SAYFA-' + suffix, 'SAYFA' + suffix, originId(multiHome, 'policy')),
        demo.db
          .prepare(
            "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id) VALUES(?,'demo-agency',?,'demo-member-owner')",
          )
          .bind('page-renewal-' + suffix, policy),
      );
    }
    await demo.db.batch(batch);
    await page.goto(origin + '/customers/renew-multi?section=sales');
    const openOffers = page
      .getByRole('link')
      .filter({ hasText: 'Teklifleri aç' })
      .filter({ hasText: 'SAYFA-' });
    await page.getByRole('button', { name: 'Sonraki yenilemeler' }).waitFor();
    assert.equal(await openOffers.count(), 20);
    const seen = await openOffers.allInnerTexts();
    await page.getByRole('button', { name: 'Sonraki yenilemeler' }).click();
    await page.getByRole('button', { name: 'İlk yenilemeler' }).waitFor();
    await openOffers.first().waitFor();
    assert.equal(await openOffers.count(), 1);
    assert.equal(new Set([...seen, ...(await openOffers.allInnerTexts())]).size, 21);
    await page.getByRole('button', { name: 'İlk yenilemeler' }).click();
    await page.getByRole('button', { name: 'Sonraki yenilemeler' }).waitFor();
    assert.deepEqual(await openOffers.allInnerTexts(), seen);
    console.info('RENEWAL_OPERATIONS PASS 21 open renewals across both customer offer pages');
  } else {
    stage = 'floating-menu';
    await page.goto(origin + '/renewals?view=OPEN');
    const firstRow = page.getByRole('row').filter({ hasText: 'Deniz Yılmaz' });
    const trigger = firstRow.getByRole('button', { name: 'İşlem', exact: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await trigger.scrollIntoViewIfNeeded();
      const height = await firstRow.evaluate((row) => row.getBoundingClientRect().height);
      const measure = () => page.evaluate(() => globalThis.document.documentElement.scrollHeight);
      const pageHeight = await measure();
      await trigger.click();
      const menu = firstRow.getByRole('link', { name: 'Not ekle', exact: true });
      await menu.waitFor();
      assert.equal(await firstRow.evaluate((row) => row.getBoundingClientRect().height), height);
      assert.equal(await measure(), pageHeight);
      assert.equal(await noOverflow(), true);
      await menu.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.ok(await trigger.evaluate((button) => button === globalThis.document.activeElement));
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    }
    await page.setViewportSize({ width: 390, height: 600 });
    const bottomRow = page.getByRole('row').filter({ hasText: 'İpek Koç' });
    const bottomTrigger = bottomRow.getByRole('button', { name: 'İşlem', exact: true });
    await bottomTrigger.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await bottomTrigger.click();
    const upperMenu = bottomRow.getByRole('link', { name: 'Not ekle', exact: true });
    const menuBox = await upperMenu.boundingBox();
    const buttonBox = await bottomTrigger.boundingBox();
    assert.ok(buttonBox && menuBox && menuBox.y < buttonBox.y);
    await upperMenu.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    console.info('RENEWAL_OPERATIONS PASS floating menu and stable row heights at 1440, 390, 320');

    if (!process.argv.includes('--finish')) {
      stage = 'direct-renewal-without-offers';
      await page.goto(origin + '/renewals?view=OPEN');
      await firstRow.getByRole('link', { name: 'Görüşmeyi aç' }).click();
      assert.equal(await page.getByRole('form', { name: 'Teklif tutarları' }).count(), 0);
      await page.getByRole('button', { name: 'Teklif geçmişi' }).click();
      await page.getByText('Eski teklif belgeleri').waitFor();
      assert.equal(await page.getByRole('button', { name: 'Tutarları kaydet' }).count(), 0);
      await demo.db
        .prepare(
          "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name) VALUES('product-4','demo-agency','company-4','demo-branch','KASKO4','Kasko 4')",
        )
        .run();
      console.info('RENEWAL_OPERATIONS PASS history separated from renewal');
    }

    stage = 'quick-company-note';
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(origin + '/renewals?view=OPEN');
    await page.getByRole('button', { name: 'Vadesi geçen', exact: true }).click();
    await action('Sentetik Kurum', 'Not ekle');
    const note = page.getByRole('form', { name: 'Yeni not', exact: true });
    await note.getByLabel('Not', { exact: true }).fill('Tarayıcı provası için sentetik not');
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
    await lostRow.getByRole('link', { name: 'Ayrıntıyı gör', exact: true }).click();
    await page.getByText('Bu dönem yenilenmedi olarak kapandı.', { exact: false }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Poliçeyi yenile', exact: true }).count(),
      0,
    );
    // The standard employee can review the loss, but only an authorized employee can reopen it.
    await page.getByText(/yetkili bir çalışan yenilemeyi yeniden açabilir/).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Yenilemeyi yeniden aç', exact: true }).count(),
      0,
    );
    await page.getByRole('link', { name: 'Yenilemelere dön', exact: true }).click();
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
    if ((await viewFilter.getAttribute('open')) === null)
      await viewFilter.locator('summary').click();
    await viewFilter.getByRole('combobox', { name: 'Yenileme durumu' }).selectOption('PORTFOLIO');
    await page.getByRole('button', { name: 'Filtreleri uygula', exact: true }).click();
    const followup = page.getByRole('row').filter({ hasText: 'Sentetik Kurum' });
    const opportunity = followup.getByRole('link', { name: 'Çalışmayı aç', exact: true });
    await opportunity.waitFor();
    assert.equal(await followup.count(), 1);
    const caseUrl = new URL(await opportunity.getAttribute('href'), page.url());
    await opportunity.click();
    await page.waitForURL(caseUrl.href);
    await page.getByRole('link', { name: 'Yenilemelere dön', exact: true }).click();
    await followup.waitFor();
    assert.equal(await page.getByRole('row').filter({ hasText: 'Sentetik Kurum' }).count(), 1);
    console.info(
      'RENEWAL_OPERATIONS PASS loss without quote, single next cycle, mobile queue return',
    );

    if (!process.argv.includes('--finish')) {
      {
        stage = 'customer-to-policy';
        await page.setViewportSize({ width: 390, height: 860 });
        await page.goto(origin + '/customers/new');
        const field = (name) => page.getByLabel(name, { exact: true });
        const button = (name) => page.getByRole('button', { name, exact: true });
        await field('Ad').fill('Yeni');
        await field('Soyad').fill('Poliçe');
        assert.equal(await field('Sigorta şirketi').count(), 0);
        assert.equal(await button('Kaydet ve teklif tutarı gir').count(), 0);
        await button('Kaydet ve poliçe ekle').click();
        await page.waitForURL('**/policies/new?customerId=*');
        await field('Sigorta şirketi')
          .getByRole('option', { name: 'Sentetik Sigorta 4' })
          .waitFor({ state: 'attached' });
        assert.equal(await field('Sigorta şirketi').inputValue(), 'demo-insurer');
        await field('Sigorta şirketi').selectOption('company-4');
        await field('Branş')
          .getByRole('option', { name: 'Kasko', exact: true })
          .waitFor({ state: 'attached' });
        assert.equal(await field('Branş').inputValue(), 'demo-branch');
        assert.equal(await noOverflow(), true);
        {
          assert.equal(await field('Başlangıç tarihi').inputValue(), date(0));
          await field('Poliçe numarası').fill('STAFF-FOUR');
          await field('Brüt prim').fill('4250,50');
          const created = page.waitForResponse(
            (r) => r.url().endsWith('/api/policies') && r.request().method() === 'POST',
          );
          await button('Poliçeyi oluştur').click();
          const response = await created;
          assert.equal(response.status(), 201);
          const saved = (await response.json()).data;
          assert.equal(saved.insurerId, 'company-4');
          assert.equal(saved.productId, 'product-4');
          await page.getByRole('heading', { name: 'STAFF-FOUR', exact: true }).waitFor();
        }
        console.info(
          'RENEWAL_OPERATIONS PASS default policy insurer, alternate company and single branch',
          stage,
        );
      }
    }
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
