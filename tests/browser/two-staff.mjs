import assert from 'node:assert/strict';
import console from 'node:console';

export async function checkTwoStaff({
  presenceOnly,
  browser,
  page,
  app,
  passwords,
  origin,
  db,
  date,
  scenarios,
  originId,
}) {
  const second = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 900 },
  });
  second.setDefaultTimeout(15000);
  assert.notEqual(page.context(), second.context());
  await second.goto(origin);
  await second.getByLabel('E-posta', { exact: true }).fill(app.DEMO_USERS[2].email);
  await second.getByLabel('Şifre', { exact: true }).fill(passwords[2]);
  await second.getByRole('button', { name: 'Giriş Yap', exact: true }).click();
  await second.getByRole('heading', { name: 'Yenilemeler', exact: true }).waitFor();
  const people = [page, second],
    members = ['demo-member-ahmet', 'demo-member-ayse'];
  const both = (fn) => Promise.all(people.map(fn));
  const button = (area, name) => area.getByRole('button', { name, exact: true });
  const rows = async (sql, ...args) =>
    (
      await db
        .prepare(sql)
        .bind(...args)
        .all()
    ).results;
  if (presenceOnly) {
    const { checkPresence } = await import('./customer-presence.mjs');
    return checkPresence({ page, second, both, db, origin, browser, app, passwords });
  }
  const notes = ['Ahmet aradı, fiyat soruldu.', 'Ayşe görüştü, dönüş bekleniyor.'];
  await both(async (p, i) => {
    await p.goto(origin + '/renewals/quick-renewal?section=note');
    await p
      .getByRole('form', { name: 'Yeni not', exact: true })
      .getByLabel('Not', { exact: true })
      .fill(notes[i]);
  });
  await both((p) => button(p, 'Notu kaydet').click());
  await both((p) => p.getByText('Not kaydedildi.', { exact: true }).waitFor());
  assert.deepEqual(
    await rows(
      "SELECT note,actor_membership_id FROM renewal_interactions WHERE renewal_id=? AND outcome='NOTE' ORDER BY actor_membership_id",
      'quick-renewal',
    ),
    notes.map((note, i) => ({ note, actor_membership_id: members[i] })),
  );
  console.info('TWO_STAFF PASS notes saved once with separate authors');
  await both(async (p) => {
    await p.goto(origin + '/renewals/quick-renewal?section=communication');
    for (const note of notes) await p.getByText(note, { exact: true }).waitFor();
  });
  console.info('TWO_STAFF PASS both employees see both notes');
  const draftNote = page.locator('#interaction-note');
  await draftNote.fill('Ahmet henüz yazıyor');
  await second.goto(origin + '/renewals/quick-renewal?section=note');
  const third = 'Ayşe dönüş yaptı';
  await second
    .getByRole('form', { name: 'Yeni not' })
    .getByLabel('Not', { exact: true })
    .fill(third);
  await button(second, 'Notu kaydet').click();
  await second.getByText('Not kaydedildi.', { exact: true }).waitFor();
  await button(page, 'İletişim geçmişini yenile').click();
  await page.getByText(third, { exact: true }).waitFor();
  assert.equal(await draftNote.inputValue(), 'Ahmet henüz yazıyor');
  assert.equal(await page.getByText(/Bu kayıt az önce değişti/).count(), 0);
  assert.equal(
    (
      await rows(
        "SELECT id FROM renewal_interactions WHERE renewal_id=? AND outcome='NOTE'",
        'quick-renewal',
      )
    ).length,
    3,
  );
  await page.getByText('Önceki kayıtlar (1)').waitFor();
  await button(
    page.getByRole('region', { name: 'Yenileme iletişim geçmişi ve kaydı' }),
    'Temizle',
  ).click();
  assert.equal(await draftNote.inputValue(), '');
  console.info('TWO_STAFF PASS manual refresh shows colleague note and leaves local draft unsaved');
  const [single, first, home, last] = scenarios;
  const quick = { id: 'quick', old: 'TEST-QUICK', days: -1 };
  const renewalId = (e) => (e.id === 'quick' ? 'quick-renewal' : originId(e, 'renewal'));
  const path = (e) => origin + '/renewals/' + renewalId(e);
  async function prepareWin(p, e) {
    await p.goto(path(e) + '?section=renew');
    const form = p.getByRole('form', { name: 'Poliçelendirme adımları', exact: true });
    assert.equal(await form.getByLabel('Poliçe numarası').inputValue(), e.old);
    await form.getByLabel('Poliçe numarası').fill(e.old + '-YENI');
    await form.getByLabel('Başlangıç tarihi').fill(date(e.days));
    await form.getByLabel('Bitiş tarihi').fill(date(365 + e.days));
    await form.getByLabel('Brüt prim').fill('1500,50');
    await form.getByLabel('Ödeme yöntemi').selectOption('demo-payment');
    await button(form, 'Devam et').click();
    if (e.plate) await form.getByText(e.plate, { exact: true }).waitFor();
    await button(form, 'Poliçeyi kaydet').waitFor();
  }
  async function prepareLoss(p, e) {
    await p.goto(path(e) + '?section=lost');
    const form = p.getByRole('form', { name: 'LOST sonuçlandırma', exact: true });
    await form.locator('select').first().selectOption('demo-loss-price');
    await form.getByLabel(/sonucunu ve seçili nedeni/).check();
  }
  async function submit(p, win) {
    const suffix = win ? '/close-won' : '/close-lost';
    const [response] = await Promise.all([
      p.waitForResponse(
        (r) =>
          (r.url().endsWith(suffix) || (!win && r.url().endsWith('/sales-cases') && !r.ok())) &&
          r.request().method() === 'POST',
      ),
      button(
        win ? p : p.getByRole('form', { name: 'LOST sonuçlandırma' }),
        win ? 'Poliçeyi kaydet' : 'Yenilenmedi olarak kaydet',
      ).click(),
    ]);
    console.info('TWO_STAFF', p === page ? 'Ahmet' : 'Ayşe', suffix, response.status());
    if (response.ok())
      await p
        .getByText(win ? /Yeni poliçe kaydedildi/ : /Yenilenmedi sonucu kaydedildi.*Sonraki dönem/)
        .first()
        .waitFor();
    if (!response.ok()) {
      const alert = p.getByRole('alert').first();
      await alert.waitFor();
      console.info('TWO_STAFF rejected', response.url(), await alert.innerText());
    }
    return response.status();
  }
  const outcome = (e) =>
    rows(
      "SELECT r.state,r.expiring_policy_id AS source,t.status,t.completed_by_membership_id AS actor,p.policy_number,v.vehicle_id FROM renewal_opportunities r JOIN tasks t ON t.renewal_id=r.id LEFT JOIN renewal_policy_links l ON l.renewal_id=r.id AND l.status='ACTIVE' LEFT JOIN policies p ON p.id=l.new_policy_id LEFT JOIN policy_vehicle_snapshots v ON v.policy_id=p.id WHERE r.id=?",
      renewalId(e),
    );
  async function checkResult(e, win, i) {
    assert.deepEqual(await outcome(e), [
      {
        state: win ? 'WON' : 'LOST',
        source: e.id === 'quick' ? 'quick-policy' : originId(e, 'policy'),
        status: 'COMPLETED',
        actor: members[i],
        policy_number: win ? e.old + '-YENI' : null,
        vehicle_id: win && e.plate ? originId(e, 'vehicle') : null,
      },
    ]);
    assert.equal(
      (await rows('SELECT id FROM policies WHERE policy_number=?', e.old + '-YENI')).length,
      win ? 1 : 0,
    );
  }
  const untouched = await outcome(home);
  await Promise.all([prepareWin(page, first), prepareWin(second, last)]);
  assert.ok((await both((p) => submit(p, true))).every((status) => status < 300));
  await checkResult(first, true, 0);
  await checkResult(last, true, 1);
  assert.deepEqual(await outcome(home), untouched);
  console.info('TWO_STAFF PASS simultaneous car renewals and unaffected home policy');
  for (const [i, e] of [home, single].entries()) {
    await Promise.all([prepareWin(page, e), prepareLoss(second, e)]);
    assert.ok((await submit(people[i], i === 0)) < 300);
    console.info('TWO_STAFF accepted and verified', e.id);
    assert.equal(await submit(people[1 - i], i === 1), 409);
    await checkResult(e, i === 0, i);
    const stale = people[1 - i];
    const notice = stale.locator('.renewal-conflict');
    await notice
      .getByText(
        i === 0 ? /Bu dönem için poliçe zaten kaydedildi/ : /Bu dönem yenilenmedi olarak kapatıldı/,
      )
      .waitFor();
    assert.equal(await notice.getByRole('button').count(), 0);
    assert(
      await stale.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1,
      ),
    );
    if (i === 1) {
      const next = notice.getByRole('link', { name: 'Sonraki dönem kaydını yeni sekmede aç' });
      await next.waitFor();
      const active = await rows(
        "SELECT id FROM sales_cases WHERE customer_id=? AND result='OPEN'",
        single.customer,
      );
      assert.equal(active.length, 1);
      assert.equal(await next.getAttribute('href'), '/sales-cases/' + active[0].id);
      await notice.getByText(/Tahmini sonraki vade/).waitFor();
      const [opportunity] = await Promise.all([stale.context().waitForEvent('page'), next.click()]);
      await opportunity
        .getByRole('heading', { name: 'Sentetik Tek Poliçe', exact: true })
        .waitFor();
      assert.equal(opportunity.url(), origin + '/sales-cases/' + active[0].id);
      await opportunity.close();
    }
    await notice.screenshot({ path: 'dist/release-audit/two-staff/' + e.id + '.png' });
    const [current] = await Promise.all([
      stale.context().waitForEvent('page'),
      notice.getByRole('link', { name: 'Güncel yenilemeyi yeni sekmede aç' }).click(),
    ]);
    await current
      .getByText(
        i === 0 ? /Bu dönem için yeni poliçe kaydedildi/ : /Bu dönem yenilenmedi olarak kapandı/,
      )
      .waitFor();
    assert.equal(current.url(), path(e));
    await current.close();
    if (i === 0) {
      const form = stale.getByRole('form', { name: 'LOST sonuçlandırma' });
      assert.equal(await form.locator('select').first().inputValue(), 'demo-loss-price');
      assert.equal(await form.getByLabel(/sonucunu ve seçili nedeni/).isChecked(), false);
    } else {
      const draft = stale.getByLabel('Poliçe numarası');
      assert.equal(await draft.inputValue(), e.old + '-YENI');
      assert(await draft.isDisabled());
    }
    console.info('TWO_STAFF PASS opposite decision blocked', e.id);
  }
  const followups = await rows(
    "SELECT c.customer_id,t.assignee_membership_id,t.status FROM sales_cases c JOIN tasks t ON t.id=c.active_task_id WHERE c.customer_id IN (?,?) AND c.result='OPEN'",
    single.customer,
    home.customer,
  );
  console.info('TWO_STAFF followups', followups);
  assert.deepEqual(followups, [
    { customer_id: single.customer, assignee_membership_id: members[1], status: 'OPEN' },
  ]);
  await both(async (p) => {
    await p.goto(origin + '/renewals?view=PORTFOLIO');
    const row = p.getByRole('row').filter({ hasText: 'Sentetik Tek Poliçe' });
    await row.getByRole('link', { name: 'Çalışmayı aç', exact: true }).waitFor();
    assert.equal(await row.count(), 1);
  });
  console.info('TWO_STAFF PASS shared next cycle exactly once');
  await both(async (p) => {
    assert.equal(await button(p, 'Arama takvimim').count(), 0);
    const row = p.getByRole('row').filter({ hasText: 'Sentetik Tek Poliçe' });
    const href = await row
      .getByRole('link', { name: 'Çalışmayı aç', exact: true })
      .getAttribute('href');
    assert.ok(href?.startsWith('/sales-cases/'));
    for (const command of ['issue-context', 'loss-context']) {
      const res = await p.request.get(origin + '/api' + href + '/' + command);
      assert.equal(res.status(), 200, command);
      if (command === 'issue-context') assert.equal((await res.json()).data.canCreate, true);
    }
  });
  console.info('TWO_STAFF PASS both employees can resolve the common next cycle');
  await both((p) => prepareWin(p, quick));
  const status = await both((p) => submit(p, true));
  assert.deepEqual([...status].sort(), [201, 409]);
  await checkResult(quick, true, status.indexOf(201));
  await people[status.indexOf(409)].getByText(/Bu dönem için poliçe zaten kaydedildi/).waitFor();
  console.info('TWO_STAFF PASS simultaneous same policy issued once, one completed follow-up');

  // Hold only the final HTTP requests until both employees have finished every preflight.
  const race = scenarios[4];
  await Promise.all([prepareWin(page, race), prepareLoss(second, race)]);
  const waiting = [];
  const releaseTogether = async (route) => {
    waiting.push(route);
    if (waiting.length === 2) await Promise.all(waiting.map((request) => request.continue()));
  };
  await page.route('**/close-won', releaseTogether, { times: 1 });
  await second.route('**/close-lost', releaseTogether, { times: 1 });
  const decisions = await both((p, i) => submit(p, i === 0));
  assert.equal(waiting.length, 2);
  const win = decisions[0] === 201;
  assert.deepEqual(decisions, win ? [201, 409] : [409, 200]);
  await checkResult(race, win, win ? 0 : 1);
  const pending = await rows(
    "SELECT c.context_kind,t.status FROM sales_cases c JOIN tasks t ON t.id=c.active_task_id WHERE c.customer_id=? AND c.result='OPEN'",
    race.customer,
  );
  assert.deepEqual(pending, win ? [] : [{ context_kind: 'NEW_BUSINESS', status: 'OPEN' }]);
  console.info('TWO_STAFF PASS simultaneous opposite decisions, no orphan or duplicate follow-up');
}
