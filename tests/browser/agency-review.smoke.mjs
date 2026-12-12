import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL, URL } from 'node:url';
import console from 'node:console';
import process from 'node:process';
import { build } from 'esbuild';
import { chromium, webkit, devices } from 'playwright';
import { demoCertificate, serveDemo } from '../../scripts/demo/https-server.mjs';

const origin = 'https://localhost:8443';
const cache = resolve('node_modules/.cache');
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, 'agency-review-'));
let demo, tls, server, browser;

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
  await demo.db
    .prepare(
      "INSERT INTO membership_permissions(id,membership_id,permission_code,scope) VALUES('review-read-claims','demo-member-ayse','claim.read','UNSCOPED')",
    )
    .run();
  await demo.db
    .prepare(
      "UPDATE customers SET phone='+905550000000',version=version+1 WHERE id='demo-customer-9'",
    )
    .run();
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  const phone = process.argv.includes('--touch');
  browser = phone
    ? await webkit.launch({ headless: true })
    : await chromium.launch({
        headless: true,
        ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
      });
  const output = resolve(
    phone ? 'dist/release-audit/acceptance-1212/webkit' : 'dist/release-audit/agency-review-1212',
  );
  await mkdir(output, { recursive: true });
  const results = [],
    errors = [];
  const shared = [
    'renewals',
    'customers',
    'policies',
    'claims',
    'renewals/analysis',
    'renewals?view=PORTFOLIO',
    'renewals?view=LOST',
  ];
  const owner = ['catalogs', 'agency-settings', 'agency-settings/operations', 'personnel'];
  for (const [index, role] of ['owner', 'staff', 'second'].entries()) {
    const p = await browser.newPage({
      ignoreHTTPSErrors: true,
      ...(phone
        ? { ...devices['iPhone 13'], deviceScaleFactor: 1 }
        : { viewport: { width: 1440, height: 900 } }),
    });
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => errors.push([role, stage, e.name]));
    p.on('response', (r) => {
      // This isolated demo has no production backup observer. Verify its full response below.
      if (
        stage === 'owner agency-settings/operations' &&
        new URL(r.url()).pathname === '/api/ops/readiness' &&
        r.status() === 503
      )
        return;
      if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/api/') && stage !== 'login')
        errors.push([role, stage, r.status(), new URL(r.url()).pathname]);
    });
    stage = 'login';
    await p.goto(origin);
    await p.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[index].email);
    await p.getByLabel('Şifre', { exact: true }).fill(passwords[index]);
    const login = p.getByRole('button', { name: 'Giriş Yap', exact: true });
    if (phone) {
      // Windows WebKit reports zero maxTouchPoints even for emulated touch input.
      await login.evaluate((el) =>
        el.addEventListener(
          'pointerdown',
          (event) => {
            globalThis.document.documentElement.dataset.pointer = event.pointerType;
          },
          { once: true },
        ),
      );
      await login.tap();
      assert.equal(
        await p.evaluate(() => globalThis.document.documentElement.dataset.pointer),
        'touch',
      );
    } else await login.click();
    await p.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
    if (phone)
      assert.ok(await p.evaluate(() => globalThis.matchMedia('(pointer: coarse)').matches));
    for (const path of index ? shared.concat('personnel') : shared.concat(owner)) {
      stage = role + ' ' + path;
      const readiness =
        path === 'agency-settings/operations'
          ? p.waitForResponse((r) => new URL(r.url()).pathname === '/api/ops/readiness')
          : null;
      await p.goto(origin + '/' + path);
      if (readiness) {
        const r = await readiness;
        assert.equal(r.status(), 503);
        const { success, data } = await r.json();
        assert.equal(success, false);
        assert.equal(data.schema, 'OK');
        assert.equal(data.database, 'OK');
        assert.equal(data.backup, 'UNKNOWN');
        assert.equal(data.backupObservationConfigured, false);
        await p.getByText(/Bugünkü tarama doğrulanana kadar/).waitFor();
      }
      const denied = (index === 1 && path === 'claims') || (index !== 0 && path === 'personnel');
      await p.locator('main h1,main h2').first().waitFor();
      await p.waitForLoadState('networkidle');
      assert.equal(
        await p.getByRole('heading', { name: 'Erişim izni gerekli' }).count(),
        denied ? 1 : 0,
        stage,
      );
      if (path === 'claims')
        assert.equal(
          await p.getByRole('button', { name: 'Yeni hasar kaydı' }).count(),
          index === 0 ? 1 : 0,
        );
      if (path === 'catalogs')
        assert.equal(await p.getByRole('button', { name: 'Pasifleştir' }).count(), 0);
      if (path === 'personnel' && !index)
        await p.getByRole('button', { name: 'Personel oluştur' }).waitFor();
      for (const width of phone ? [390, 320] : [1440, 768, 390, 320]) {
        await p.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
        await p.evaluate(() =>
          globalThis.document.fonts.ready.then(
            () =>
              new Promise((resolve) =>
                globalThis.requestAnimationFrame(() =>
                  globalThis.requestAnimationFrame(() => resolve(true)),
                ),
              ),
          ),
        );
        if (path === 'customers' && width <= 390) {
          const link = p.locator('.customer-row-contact a[href^="tel:"]').first();
          assert.ok(await link.isVisible());
          assert.ok((await link.boundingBox()).height >= 44);
          assert.ok(
            (
              await p
                .locator('.customer-row-expiry')
                .first()
                .evaluate((el) => globalThis.getComputedStyle(el, '::before').content)
            ).includes('En yakın vade'),
          );
        }
        const entry = await p.evaluate(() => ({
          overflow: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
          heading: globalThis.document.querySelector('main h1,main h2')?.textContent,
          alerts: Array.from(
            globalThis.document.querySelectorAll('[role=alert]'),
            (el) => el.textContent,
          ),
          text: globalThis.document.body.innerText,
        }));
        const id = role + '-' + path.replace(/[^a-zA-Z0-9-]/g, '-') + '-' + width;
        results.push({ id, ...entry });
        if (entry.alerts.length) errors.push([id, 'alert']);
        if (entry.overflow > 0) errors.push([id, entry.overflow]);
        if (index < 2 && width !== 768)
          await p.screenshot({ path: join(output, id + '.png'), animations: 'disabled' });
      }
      console.info(stage, results.at(-1).heading);
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    }
    await p.context().close();
  }
  await writeFile(join(output, 'pages.json'), JSON.stringify(results));
  if (errors.length) console.error('REVIEW_ERRORS', errors.slice(0, 15));
  assert.deepEqual(errors, []);
  console.info('AGENCY_REVIEW PASS', results.length);
} catch (error) {
  console.error(
    'AGENCY_REVIEW FAIL',
    stage,
    error.name,
    error.stack?.match(/agency-review\.smoke\.mjs:\d+:\d+/)?.[0],
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  await demo?.dispose();
  await tls?.dispose();
  if (directory.startsWith(cache + sep)) await rm(directory, { recursive: true, force: true });
}
