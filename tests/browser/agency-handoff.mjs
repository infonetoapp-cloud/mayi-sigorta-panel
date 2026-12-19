import assert from 'node:assert/strict';
import console from 'node:console';
import { mkdir } from 'node:fs/promises';
import { webkit, devices } from 'playwright';

const output = 'dist/release-audit/acceptance-1212';
const role = (p, r, name) => p.getByRole(r, { name, exact: true });
const row = (p, text) => p.getByRole('row').filter({ hasText: text });
export async function checkHandoff({
  browser,
  app,
  passwords,
  origin,
  db,
  date,
  scenarios,
  originId,
}) {
  await mkdir(output, { recursive: true });
  const mobile = await webkit.launch({ headless: true });
  const errors = [];
  let step = 'start';
  const at = (s) => {
    step = s;
    console.info('HANDOFF', s);
  };
  const tap = (item) => (item.page().viewportSize().width < 600 ? item.tap() : item.click());
  const shot = async (p, name) => {
    await p.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
    const over = await p.evaluate(
      () => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
    );
    assert.ok(over <= 1, name + ' overflow ' + over);
  };
  async function session(i, phone) {
    const b = phone ? mobile : browser;
    const p = await b.newPage({
      ignoreHTTPSErrors: true,
      locale: 'tr-TR',
      timezoneId: 'Europe/Istanbul',
      ...(phone
        ? { ...devices['iPhone 13'], deviceScaleFactor: 1 }
        : { viewport: { width: 1366, height: 768 } }),
    });
    p.setDefaultTimeout(20000);
    p.on('pageerror', (e) => errors.push([i, step, e.name]));
    await p.goto(origin);
    await p.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[i].email);
    await p.getByLabel('Şifre', { exact: true }).fill(passwords[i]);
    await tap(role(p, 'button', 'Giriş Yap'));
    await role(p, 'heading', 'Yenilemeler').waitFor();
    const search = role(p, 'searchbox', 'Ad, telefon, plaka veya poliçe numarası');
    await search.fill('Sentetik Çok Poliçe');
    await search.press('Enter');
    await p.waitForURL((u) => u.searchParams.get('q') === 'Sentetik Çok Poliçe');
    for (const e of scenarios.slice(2)) await row(p, e.old).waitFor();
    return p;
  }
  try {
    for (const turn of [0, 1]) {
      const entry = scenarios[turn ? 3 : 1];
      const startDay = date(entry.days);
      const anniversary = new Date(startDay);
      anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
      if (anniversary.getUTCDate() !== new Date(startDay).getUTCDate()) anniversary.setUTCDate(0);
      const endDay = anniversary.toISOString().slice(0, 10);
      const opens = new Date(anniversary.valueOf() - 30 * 86400000).toISOString().slice(0, 10);
      at('sessions ' + turn);
      const [owner, first, second] = await Promise.all(
        [0, 1, 2].map((i) => session(i, turn ? i !== 1 : i === 1)),
      );
      const [writer, observer] = turn ? [second, first] : [first, second];
      await shot(writer, 'list' + turn);
      at('owner-analysis');
      await tap(role(owner, 'link', 'Yenileme Analizi'));
      await owner.locator('.analysis-overview').waitFor();
      const thisMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' })
        .format(new Date())
        .slice(0, 7);
      if (!startDay.startsWith(thisMonth)) {
        await tap(role(owner, 'link', 'Gelecek ay'));
        await owner
          .locator('.analysis-months [aria-current="date"]')
          .filter({ hasText: 'Gelecek ay' })
          .waitFor();
        await owner.locator('.analysis-overview').waitFor();
      }
      const won = owner.locator('.analysis-legend .renewal-analysis-tile--won strong');
      const before = Number((await won.innerText()).replaceAll('.', ''));
      await shot(owner, 'owner' + turn);
      at('customer ' + entry.old);
      const selected = row(writer, entry.old);
      await selected.getByText(entry.plate, { exact: true }).waitFor();
      await tap(role(selected, 'link', 'Yenile'));
      const form = role(writer, 'form', 'Poliçelendirme adımları');
      assert.equal(await form.getByLabel('Poliçe numarası').inputValue(), entry.old);
      assert.equal(await form.getByLabel('Kayıtlı teklif').count(), 0);
      at('form');
      const start = form.getByLabel('Başlangıç tarihi');
      const end = form.getByLabel('Bitiş tarihi');
      console.info(
        'DEFAULTS',
        await start.inputValue(),
        await end.inputValue(),
        await form.getByLabel('Sigorta şirketi').inputValue(),
      );
      await shot(writer, 'form' + turn);
      const renewedNumber = turn === 0 ? entry.old : entry.old + '-YENI';
      if (turn !== 0) await form.getByLabel('Poliçe numarası').fill(renewedNumber);
      assert.equal(await form.getByLabel('Sigorta şirketi').inputValue(), 'demo-insurer');
      assert.equal(await start.inputValue(), startDay);
      assert.equal(await end.inputValue(), endDay);
      await form.getByLabel('Brüt prim').fill('1500,50');
      await form.getByLabel('Ödeme yöntemi').selectOption('demo-payment');
      await tap(role(form, 'button', 'Devam et'));
      await form.getByText(entry.plate, { exact: true }).waitFor();
      await shot(writer, 'check' + turn);
      await tap(role(form, 'button', 'Poliçeyi kaydet'));
      const receipt = role(writer, 'region', 'Kaydedilen poliçe');
      await receipt.getByText(renewedNumber, { exact: true }).waitFor();
      await receipt.getByText(entry.plate, { exact: true }).waitFor();
      await receipt.locator('time[datetime="' + endDay + '"]').waitFor();
      await shot(writer, 'saved' + turn);
      at('other sessions after save');
      for (const p of [owner, observer])
        await p.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
      // Search includes future periods. Insurers may reuse the number on the new policy.
      const period = (number, day) =>
        row(observer, number).filter({ has: observer.locator('time[datetime="' + day + '"]') });
      await period(entry.old, startDay).waitFor({ state: 'hidden' });
      const successor = period(renewedNumber, endDay);
      await successor.getByText(entry.plate, { exact: true }).waitFor();
      assert.equal(await successor.count(), 1);
      assert.equal(await role(successor, 'link', 'Yenile').count(), 0);
      await row(observer, scenarios[2].old).waitFor();
      assert.equal(
        await role(observer, 'searchbox', 'Ad, telefon, plaka veya poliçe numarası').inputValue(),
        'Sentetik Çok Poliçe',
      );
      await owner.waitForFunction(
        (n) =>
          Number(
            globalThis.document
              .querySelector('.analysis-legend .renewal-analysis-tile--won strong')
              ?.innerText.replaceAll('.', ''),
          ) ===
          n + 1,
        before,
      );
      console.info(
        'HANDOFF PASS updated list, preserved customer filter and correct analysis increase',
      );
      await shot(observer, 'observer' + turn);
      await tap(role(receipt, 'link', 'Müşteri kartı'));
      await writer.waitForURL(
        (u) =>
          u.pathname === '/customers/renew-multi' && u.searchParams.get('section') === 'policies',
      );
      at('profile to selected policy and back');
      const policyLink = writer
        .locator('.customer-section-record')
        .filter({ hasText: renewedNumber })
        .filter({ has: writer.locator('time[datetime="' + opens + '"]') });
      await policyLink.getByText(entry.plate, { exact: true }).waitFor();
      await policyLink.locator('time[datetime="' + opens + '"]').waitFor();
      await policyLink.scrollIntoViewIfNeeded();
      await shot(writer, 'profile' + turn);
      await tap(policyLink);
      await role(writer, 'heading', renewedNumber).waitFor();
      await shot(writer, 'policy' + turn);
      await tap(role(writer, 'link', 'Müşterinin poliçelerine dön'));
      await policyLink.waitFor();
      console.info('HANDOFF PASS selected policy and return');
      const linked = await db
        .prepare(
          "SELECT v.vehicle_id FROM renewal_policy_links l JOIN policy_vehicle_snapshots v ON v.policy_id=l.new_policy_id WHERE l.renewal_id=? AND l.status='ACTIVE'",
        )
        .bind(originId(entry, 'renewal'))
        .all();
      assert.deepEqual(linked.results, [{ vehicle_id: originId(entry, 'vehicle') }]);
      await Promise.all([owner, first, second].map((p) => p.close()));
    }
    assert.deepEqual(errors, []);
    console.info('HANDOFF PASS');
  } finally {
    await mobile.close();
  }
}
