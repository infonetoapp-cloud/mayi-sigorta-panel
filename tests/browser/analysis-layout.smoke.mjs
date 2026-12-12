import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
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
  tls = await demoCertificate();
  server = await serveDemo(demo, tls);
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  });
  const output = resolve('dist/release-audit/mobile-analysis-1212');
  await mkdir(output, { recursive: true });
  const p = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  p.setDefaultTimeout(25000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.name));
  stage = 'login';
  await p.goto(origin);
  await p.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[0].email);
  await p.getByLabel('Şifre', { exact: true }).fill(passwords[0]);
  await p.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await p.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();

  const results = [];
  const widths = [320, 360, 390, 540, 640, 768, 960, 1024, 1191, 1280, 1440];
  async function capture(view) {
    for (const width of widths) {
      stage = view + ' ' + width;
      await p.setViewportSize({ width, height: width < 640 ? 844 : 960 });
      await p.evaluate(async () => {
        await globalThis.document.fonts.ready;
        await new Promise((done) =>
          globalThis.requestAnimationFrame(() =>
            globalThis.requestAnimationFrame(() => done(true)),
          ),
        );
      });
      const metrics = await p.evaluate(() => {
        const doc = globalThis.document;
        const root = doc.querySelector('main');
        const box = (el) => el.getBoundingClientRect();
        const row = root.querySelector('tbody tr');
        return {
          overflow: doc.documentElement.scrollWidth - globalThis.innerWidth,
          firstRow: row ? Math.round(box(row).top) : null,
          clipped: [
            ...root.querySelectorAll(
              '.analysis-dashboard a,.analysis-controls a,.renewal-list-heading-actions [data-slot],.renewal-deadline-filter button,.analysis-rate,.analysis-donut,.analysis-grid,.renewal-section-switch button',
            ),
          ]
            .filter((el) => box(el).width > 0 && el.scrollWidth > el.clientWidth + 2)
            .map((el) => el.className),
          ring: root.querySelectorAll('.analysis-donut [data-outcome]').length,
        };
      });
      results.push({ stage, ...metrics });
      if (
        metrics.overflow ||
        metrics.clipped.length ||
        (view === 'home' && width <= 390 && (!metrics.firstRow || metrics.firstRow > 370)) ||
        (view === 'summary' && metrics.ring !== 3)
      )
        errors.push({ stage, ...metrics });
      if ([320, 390, 768, 1280, 1440].includes(width))
        await p.screenshot({
          path: join(output, view + '-' + width + '.png'),
          animations: 'disabled',
        });
      if (view === 'summary' && [390, 1440].includes(width))
        await p.locator('.renewal-analysis').screenshot({
          path: join(output, view + '-full-' + width + '.png'),
          animations: 'disabled',
        });
    }
  }
  await p.locator('.renewal-table tbody tr').first().waitFor();
  await capture('home');
  // Deterministic illustrative counts for visual and responsive checks only.
  // The app-shell analysis walkthrough exercises real filtered reads and writes separately.
  const counts = (won, lost, open, overdue = 0) => ({
    total: won + lost + open,
    won,
    lost,
    open,
    overdue,
    voided: 0,
    unverified: 0,
  });
  const amount = (minor) => [{ currency: 'TRY', minor: String(minor) }];
  const branch = (name, id, values) => ({ id, name, counts: values });
  const branches = [
    branch('Kasko', 'auto', counts(45, 6, 9, 3)),
    branch('Trafik', 'traffic', counts(24, 4, 12, 2)),
    branch('Konut', 'home', counts(15, 2, 3)),
  ];
  const summary = {
    counts: counts(84, 12, 24, 5),
    branches,
    branchOptions: branches,
    insurerOptions: [],
    previous: {
      from: '2025-12-01',
      to: '2025-12-31',
      branches: [
        branch('Kasko', 'auto', counts(39, 11, 10)),
        branch('Trafik', 'traffic', counts(28, 7, 5)),
        branch('Konut', 'home', counts(12, 5, 3)),
      ],
    },
    insurers: [
      branch('Anadolu Sigorta', 'ins1', counts(60, 9, 18)),
      branch('Örnek Sigorta', 'ins2', counts(24, 3, 6)),
    ],
    recoveredCustomers: 8,
    unrecoveredCustomers: 14,
    reasons: [
      { id: 'price', name: 'Fiyat', count: 7, amounts: amount(9200000) },
      { id: 'sold', name: 'Araç satıldı', count: 3, amounts: amount(4800000) },
      { id: 'other', name: 'Diğer', count: 2, amounts: amount(2000000) },
    ],
    premiums: {
      newPremium: amount(104000000),
      preservedPremium: amount(84000000),
      lostPremium: amount(16000000),
    },
    timestamp: '2026-12-12T09:10:00Z',
  };
  await p.route('**/api/renewals/analysis?*', (r) =>
    r.fulfill({ json: { success: true, data: summary } }),
  );
  await p.goto(origin + '/renewals/analysis?period=due&from=2026-12-01&to=2026-12-31');
  await p.locator('.analysis-donut').waitFor();
  await capture('summary');
  await p.getByRole('link', { name: /^Yenilenen, 84 kayıt/ }).focus();
  assert.equal(
    await p
      .locator('[data-outcome="lost"]')
      .evaluate((el) => globalThis.getComputedStyle(el).opacity),
    '0.35',
  );
  await writeFile(join(output, 'layout.json'), JSON.stringify(results));
  if (errors.length) console.error('Layout errors', errors);
  assert.deepEqual(errors, []);
  console.info('ANALYSIS LAYOUT PASS', results.length);
} catch (error) {
  console.error(
    'ANALYSIS LAYOUT FAIL',
    stage,
    error.name,
    error.stack?.match(/analysis-layout\.smoke\.mjs:\d+:\d+/)?.[0],
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  await demo?.dispose();
  await tls?.dispose();
  if (directory.startsWith(cache + sep)) await rm(directory, { recursive: true, force: true });
}
