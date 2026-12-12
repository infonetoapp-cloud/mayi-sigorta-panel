import assert from 'node:assert/strict';
import console from 'node:console';
import { mkdir } from 'node:fs/promises';

export async function checkPresence({ page, second, both, db, origin, browser, app, passwords }) {
  const dir = 'dist/release-audit/viewers-1212/';
  await mkdir(dir, { recursive: true });
  await db
    .prepare("UPDATE customers SET phone='+905550000000',version=version+1 WHERE id='renew-multi'")
    .run();
  const snapshot = async () =>
    (
      await db
        .prepare(
          "SELECT r.id,r.state,r.version,t.id task,t.status,t.version task_version,c.version customer_version FROM renewal_opportunities r JOIN tasks t ON t.renewal_id=r.id JOIN customers c ON c.id=t.customer_id WHERE t.customer_id='renew-multi' ORDER BY t.id",
        )
        .all()
    ).results;
  const initial = await snapshot();
  const owner = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 850 },
  });
  const staff = [page, second, owner];
  const everyone = (fn) => Promise.all(staff.map(fn));
  const commands = [];
  await everyone(async (p) => {
    p.setDefaultTimeout(30000);
    p.on('request', (req) => {
      if (req.url().endsWith('/presence')) commands.push(req.postDataJSON().action);
    });
  });
  await owner.goto(origin);
  await owner.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[0].email);
  await owner.getByLabel('Şifre', { exact: true }).fill(passwords[0]);
  await owner.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await owner.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  const customer = '/customers/renew-multi';
  const renewal = '/renewals/matrix-renewal-multi-auto?section=communication';
  const notice = (p) => p.locator('.customer-viewers');
  async function sees(p, names) {
    const text = names + ' şu an bu müşteriyi görüntülüyor.';
    await p.getByText(text, { exact: true }).waitFor();
    assert.equal(await notice(p).count(), 1);
    assert.equal(await notice(p).locator('button,a,input').count(), 0);
    assert.equal(await p.getByRole('button', { name: /Ben arıyorum|Aramayı bitir/ }).count(), 0);
    assert(
      await p.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
  }
  await page.goto(origin + customer);
  await page.locator('.customer-call-fact a[href^="tel:"]').waitFor();
  assert.equal(await notice(page).count(), 0);
  await second.goto(origin + renewal);
  await both((p, i) => sees(p, i ? 'Ahmet' : 'Ayşe'));
  await notice(second).screenshot({ path: dir + 'calisan.png' });
  console.info('VIEWERS PASS employees see each other, with one passive message');
  await owner.goto(origin + customer);
  await everyone((p, i) =>
    sees(p, ['Acente Sahibi ve Ayşe', 'Acente Sahibi ve Ahmet', 'Ahmet ve Ayşe'][i]),
  );
  await notice(owner).screenshot({ path: dir + 'sahip.png' });
  await notice(second).screenshot({ path: dir + 'mobil.png' });
  console.info('VIEWERS PASS owner and both employees see only other viewers');
  // Keep the synthetic number inside the browser. Observe defaultPrevented after React's handlers.
  await everyone(async (p) => {
    const link = p.locator('.customer-call-fact a[href^="tel:"]').first();
    assert.equal(await link.getAttribute('href'), 'tel:+905550000000');
    const blocked = await link.evaluate((el) => {
      let intercepted = true;
      globalThis.document.addEventListener(
        'click',
        (event) => {
          intercepted = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      el.click();
      return intercepted;
    });
    assert.equal(blocked, false);
  });
  console.info('VIEWERS PASS all three phone links retain native behavior, without a real call');
  const [left] = await Promise.all([
    owner.waitForResponse(
      (r) => r.url().endsWith('/presence') && r.request().postDataJSON().action === 'leave',
    ),
    owner.getByRole('link', { name: 'Müşteri listesine dön', exact: true }).click(),
  ]);
  assert.equal(left.status(), 200);
  await owner.goto(origin + '/customers/renew-single');
  await both((p, i) => sees(p, i ? 'Ahmet' : 'Ayşe'));
  assert.equal(await notice(owner).count(), 0);
  await second.setViewportSize({ width: 320, height: 850 });
  for (const target of [
    '/renewals/matrix-renewal-multi-auto-second?section=communication',
    '/policies/matrix-policy-multi-auto',
    customer + '?section=sales&offer=new',
    '/policies/new?customerId=renew-multi',
  ]) {
    await second.goto(origin + target);
    await sees(second, 'Ahmet');
    console.info('VIEWERS PASS 320px', target);
  }
  await second.goto(origin + '/customers/renew-single');
  await notice(page).waitFor({ state: 'hidden', timeout: 50000 });
  await Promise.all([sees(second, 'Acente Sahibi'), sees(owner, 'Ayşe')]);
  assert.deepEqual(await snapshot(), initial);
  assert.ok(commands.includes('watch') && commands.includes('leave'));
  assert.ok(commands.every((action) => ['watch', 'leave'].includes(action)));
  console.info(
    'VIEWERS PASS other customer isolated, stale notice cleared, no call commands or business edits',
  );
}
