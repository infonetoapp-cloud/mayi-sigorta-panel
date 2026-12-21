import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthShell } from '../src/app/AuthShell';

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
let owner = false;
let state = 'NORMAL';
const workPage = {
  items: [],
  unassignedItems: [],
  nextCursor: null,
  hasMore: false,
  unassignedNextCursor: null,
  unassignedHasMore: false,
  canSeeUnassigned: false,
  canAssign: false,
  timezone: 'Europe/Istanbul',
  todayLocalDate: '2026-11-21',
  now: '2026-11-21T09:00:00Z',
};
const testFollowUp = {
  kind: 'RENEWAL_FOLLOWUP',
  taskId: 'old',
  customerId: 'customer-old',
  customerDisplayName: 'Deniz Yılmaz',
  title: 'Vade görüşmesi',
  dueAt: '2026-11-20T09:00:00Z',
  taskVersion: 1,
  assigneeMembershipId: null,
  bucket: 'OVERDUE',
  isUnassigned: true,
  renewalId: 'renewal-old',
  customerEmail: null,
  customerPhone: null,
  policyId: null,
  policyNumber: null,
  policyEndDate: null,
  renewalAssigneeMembershipId: null,
  renewalState: 'CONTACT_PENDING',
  renewalVersion: 1,
};
let memberPermissions = ['customer.read', 'policy.read', 'renewal.read', 'task.read'];
const fetcher = vi.fn(async (path: string) => {
  if (path === '/api/auth/session')
    return reply({
      state,
      email: 'staff@demo.invalid',
      isOwner: owner,
      permissions: owner ? [] : memberPermissions,
    });
  if (path.endsWith('csrf-token')) return reply({ token: 'synthetic-csrf' });
  if (path.startsWith('/api/tasks/today')) return reply(workPage);
  if (path.startsWith('/api/renewals?'))
    return reply({ items: [], tracking: [], nextCursor: null });
  if (path.startsWith('/api/customers'))
    return reply({ items: [], hasMore: false, nextCursor: null });
  if (path.startsWith('/api/personnel')) return reply({ personnel: [], nextCursor: null });
  return reply({});
});
beforeEach(() => {
  // The recovery report scrolls to its drill-down heading in a browser.
  Element.prototype.scrollIntoView = vi.fn();
  memberPermissions = ['customer.read', 'policy.read', 'renewal.read', 'task.read'];
  owner = false;
  state = 'NORMAL';
  window.history.replaceState(null, '', '/');
  fetcher.mockClear();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});
it('opens Renewals and loads the queue only when requested', async () => {
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yenilemeler' }, { timeout: 4000 });
  expect((await screen.findByRole('link', { name: 'Müşteriler' })).getAttribute('href')).toBe(
    '/customers',
  );
  expect(screen.queryByRole('button', { name: 'Takip listesi' })).toBeNull();
  expect(screen.queryByText(/M1-T01|FAIL-CLOSED|INDIVIDUAL|Sistem Temeli/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Genel Bakış' })).toBeNull();
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    '/api/auth/session',
    '/api/renewals?inbox=1&limit=20',
  ]);
  expect(screen.queryByRole('menuitem', { name: 'Çıkış Yap' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hesap menüsü' }));
  expect(screen.getByText('staff@demo.invalid')).toBeTruthy();
});
it('uses the shared breadcrumb to return home', async () => {
  window.history.replaceState(null, '', '/today-work');
  render(<AuthShell />);
  // First visit loads the follow-up page lazily; allow the same time as the other lazy page below.
  await screen.findByRole('heading', { name: 'Takip listesi' }, { timeout: 4000 });
  const breadcrumb = screen.getByRole('navigation', { name: 'Bulunduğunuz bölüm' });
  expect(
    within(breadcrumb).getByRole('link', { name: 'Yenilemeler bölümüne dön' }).getAttribute('href'),
  ).toBe('/renewals');
  fireEvent.click(within(breadcrumb).getByRole('link', { name: 'Çalışma alanı' }));
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  expect(window.location.pathname).toBe('/renewals');
});
it('returns an older workload URL to Renewals without requesting statistics', async () => {
  window.history.replaceState(null, '', '/workload');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  expect(window.location.pathname).toBe('/renewals');
  expect(screen.queryByText('İş yükü özeti')).toBeNull();
  expect(fetcher.mock.calls.every(([url]) => !url.includes('/statistics'))).toBe(true);
});
it('keeps filtered renewals free of the separate task panel', async () => {
  window.history.replaceState(null, '', '/renewals?vade=near');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  expect(screen.queryByRole('button', { name: 'Takip listesi' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.startsWith('/api/tasks/'))).toBe(false);
});

const recoveryPage = '/renewals/analysis?metric=unrecovered';
it('shows a recoverable failure in the owner queue panel', async () => {
  owner = true;
  let attempts = 0;
  vi.stubGlobal('fetch', (path: string) =>
    path.startsWith('/api/tasks/today') && ++attempts === 1 ? reply({}, 503) : fetcher(path),
  );
  window.history.replaceState(null, '', recoveryPage);
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('button', { name: 'Takip listesi' }, { timeout: 4000 }));
  const drawer = within(await screen.findByRole('dialog', { name: 'Takip listesi' }));
  fireEvent.click(await drawer.findByRole('button', { name: 'Yeniden dene' }));
  await drawer.findByText('Açık takip bulunamadı.');
  expect(attempts).toBe(2);
});
it('puts the earliest urgent task first and opens its authorized assignment section', async () => {
  owner = true;
  vi.stubGlobal('fetch', (path: string) =>
    path === '/api/tasks/today?limit=20&unified=true'
      ? reply({
          ...workPage,
          canSeeUnassigned: true,
          canAssign: true,
          hasMore: true,
          nextCursor: 'more',
          items: [
            testFollowUp,
            {
              ...testFollowUp,
              taskId: 'today',
              customerDisplayName: 'Ece Kaya',
              assigneeMembershipId: 'staff-1',
              isUnassigned: false,
              bucket: 'TODAY',
              dueAt: '2026-11-21T10:00:00Z',
            },
            {
              ...testFollowUp,
              taskId: 'upcoming',
              customerDisplayName: 'Mert Demir',
              assigneeMembershipId: 'staff-1',
              isUnassigned: false,
              bucket: 'UPCOMING',
              dueAt: '2026-11-23T09:00:00Z',
            },
          ],
        })
      : fetcher(path),
  );
  window.history.replaceState(null, '', recoveryPage);
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('button', { name: 'Takip listesi' }, { timeout: 4000 }));
  const renewals = within(await screen.findByRole('dialog', { name: 'Takip listesi' }));
  await renewals.findByText('Deniz Yılmaz');
  const [overdue, today, upcoming] = renewals.getAllByRole('listitem');
  if (!overdue || !today || !upcoming) throw new Error('Expected all three renewal rows');
  const lead = within(overdue);
  expect(lead.getByText('Deniz Yılmaz')).toBeTruthy();
  expect(lead.getByText('Görev gecikti')).toBeTruthy();
  expect(lead.getByRole('link', { name: /Sorumlu ata/ }).getAttribute('href')).toBe(
    '/today-work?task=old&queue=WORK&work=task',
  );
  expect(within(today).getByText('Ece Kaya')).toBeTruthy();
  expect(within(today).getByText(/13:00/)).toBeTruthy();
  expect(within(upcoming).getByText('Mert Demir')).toBeTruthy();
  expect(renewals.getByRole('button', { name: 'Daha fazla takip yükle' })).toBeTruthy();
});
it('surfaces the next authorized upcoming task when there is nothing due today', async () => {
  vi.stubGlobal('fetch', (path: string) =>
    path === '/api/tasks/today?limit=20'
      ? reply({
          ...workPage,
          items: [
            {
              ...testFollowUp,
              taskId: 'later',
              assigneeMembershipId: 'staff-1',
              isUnassigned: false,
              bucket: 'UPCOMING',
              dueAt: '2026-11-23T09:00:00Z',
            },
          ],
        })
      : fetcher(path),
  );
  window.history.replaceState(null, '', recoveryPage);
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('button', { name: 'Takip listesi' }, { timeout: 4000 }));
  const lead = within(await screen.findByRole('dialog', { name: 'Takip listesi' }));
  expect(await lead.findByText('Yaklaşan')).toBeTruthy();
  expect(lead.getByRole('link', { name: /Görüşmeyi aç/ }).getAttribute('href')).toBe(
    '/today-work?task=later&queue=WORK&work=communication',
  );
  expect(lead.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByRole('link', { name: 'İşletim durumu' })).toBeNull();
});
it('returns a focused conversation to the same filtered queue row', async () => {
  const task = {
    ...testFollowUp,
    assigneeMembershipId: 'staff-1',
    isUnassigned: false,
    customerPhone: '000 000 00 01',
    policyId: 'sample-policy',
    policyNumber: 'DEMO-1',
    policyEndDate: '2026-11-29',
    policyBranchName: 'Kasko',
  };
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/tasks/today?limit=20&q=Deniz')
      return reply({
        ...workPage,
        items: [{ ...task, taskId: 'another', customerDisplayName: 'Deniz Kaya' }],
        hasMore: true,
        nextCursor: 'next-page',
      });
    if (path.startsWith('/api/tasks/')) return reply({ ...workPage, items: [task] });
    if (path === '/api/customers/customer-old/coverage?types=all')
      return reply({
        asOfDate: '2026-11-21',
        timezone: workPage.timezone,
        available: true,
        activePolicyCount: 5,
        expiredPolicyCount: 0,
        scheduledPolicyCount: 0,
        cancelledPolicyCount: 0,
        voidedPolicyCount: 0,
        archivedPolicyCount: 0,
        invalidPeriodPolicyCount: 0,
        types: [
          { label: 'Kasko', count: 1 },
          { label: 'Konut', count: 1 },
          { label: 'Zorunlu Deprem Sigortası', count: 1 },
          { label: 'İşyeri Paket Sigortası', count: 1 },
          { label: 'Karayolları Motorlu Araçlar Zorunlu Mali Sorumluluk', count: 1 },
        ],
        additionalTypeCount: 0,
        nearestExpiry: null,
        policies: [],
      });
    if (path === '/api/renewals/renewal-old/interactions')
      return reply({
        interactions: [],
        lastContactAt: null,
        lastAttemptAt: null,
        customerType: 'INDIVIDUAL',
        companyContacts: [],
      });
    return fetcher(path);
  });
  window.history.replaceState(null, '', recoveryPage);
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('button', { name: 'Takip listesi' }, { timeout: 4000 }));
  const firstPanel = within(await screen.findByRole('dialog', { name: 'Takip listesi' }));
  fireEvent.change(firstPanel.getByRole('searchbox'), { target: { value: 'Deniz' } });
  fireEvent.click(firstPanel.getByRole('button', { name: 'Ara' }));
  fireEvent.click(await firstPanel.findByRole('button', { name: 'Daha fazla takip yükle' }));
  const conversation = await firstPanel.findByRole('link', {
    name: /^Görüşmeyi aç: Deniz Yılmaz, /,
  });
  await act(async () => fireEvent.click(conversation));
  await screen.findByRole('heading', { name: 'Deniz Yılmaz', level: 1 }, { timeout: 4000 });
  expect(screen.getByText(task.customerPhone)).toBeTruthy();
  expect(screen.getByText('Poliçe vadesi')).toBeTruthy();
  const branches = await screen.findByRole('list', { name: 'Yürürlükteki branşlar' });
  expect(
    within(branches)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'Kasko',
    'Konut',
    'Zorunlu Deprem Sigortası',
    'İşyeri Paket Sigortası',
    'Karayolları Motorlu Araçlar Zorunlu Mali Sorumluluk',
  ]);
  const details = screen.getByText('Müşteri ve poliçe ayrıntıları').closest('details');
  expect(details?.open).toBe(false);
  expect(screen.queryByRole('button', { name: 'Listeyi yenile' })).toBeNull();
  const toolbar = screen.getByRole('toolbar', { name: 'İşlem seçimi' });
  const communication = screen.getByRole('region', { name: 'Görüşme sonrası' });
  expect(
    within(toolbar).getByRole('button', { name: 'Görüşme sonrası', pressed: true }),
  ).toBeTruthy();
  expect(
    await within(communication).findByRole('radiogroup', { name: 'Görüşme sonucu' }),
  ).toBeTruthy();
  expect(branches.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    toolbar.compareDocumentPosition(communication) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Takip listesine dön' }));
  const returnedPanel = within(await screen.findByRole('dialog', { name: 'Takip listesi' }));
  const returnedRow = await returnedPanel.findByRole('link', { name: /Deniz Yılmaz/ });
  expect(returnedPanel.getByRole('searchbox')).toHaveProperty('value', 'Deniz');
  await waitFor(() => expect(document.activeElement).toBe(returnedRow));
  expect(window.location.pathname + window.location.search).toBe(recoveryPage);
});
it('lets a read-only employee browse customers without offering creation', async () => {
  window.history.replaceState(null, '', '/customers');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Müşteriler' });
  expect(screen.queryByRole('link', { name: 'Yeni Müşteri' })).toBeNull();
});
it('navigates the existing customer workflow with browser history and direct-link refresh', async () => {
  memberPermissions.push('customer.create');
  window.history.replaceState(null, '', '/customers');
  render(<AuthShell />);
  await screen.findByRole('link', { name: 'Yeni Müşteri' });
  fireEvent.click(screen.getByRole('link', { name: 'Yenilemeler' }));
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  expect(window.location.pathname).toBe('/renewals');
  await act(async () => {
    window.history.back();
  });
  await screen.findByRole('link', { name: 'Yeni Müşteri' });
  expect(window.location.pathname).toBe('/customers');
  await act(async () => {
    window.history.forward();
  });
  await screen.findByRole('heading', { name: 'Yenilemeler' });
});
it('names the quote workspace when opened directly', async () => {
  window.history.replaceState(null, '', '/sales-cases/test-case');
  render(<AuthShell />);
  await waitFor(() => expect(document.title).toBe('Teklif çalışması · Mayı Sigorta'));
});
it('denies employee personnel deep links without fetching management APIs', async () => {
  window.history.replaceState(null, '', '/personnel');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Erişim izni gerekli' });
  expect(screen.queryByRole('link', { name: 'Personel ve İzinler' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Acente Ayarları' })).toBeNull();
  expect(fetcher.mock.calls.some((call) => call[0].startsWith('/api/personnel'))).toBe(false);
});
it('provides separate OWNER management navigation and real personnel page', async () => {
  owner = true;
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('link', { name: 'Personel ve İzinler' }));
  await screen.findByRole('button', { name: 'Personel oluştur' }, { timeout: 4000 });
  expect(window.location.pathname).toBe('/personnel');
});
it.each([true, false])(
  'keeps Operations Status owner-only in agency settings (%s)',
  async (isOwner) => {
    owner = isOwner;
    window.history.replaceState(null, '', '/agency-settings');
    render(<AuthShell />);
    await screen.findByRole('heading', { name: 'Acente Ayarları', level: 1 });
    const operations = screen.queryByRole('link', { name: 'Sistem Durumu' });
    if (isOwner && operations) {
      expect(operations.getAttribute('href')).toBe('/agency-settings/operations');
      fireEvent.click(operations);
      await screen.findByRole('heading', { name: 'Sistem Durumu' });
      expect(
        (await screen.findByRole('link', { name: 'Acente Ayarları’na dön' })).getAttribute('href'),
      ).toBe('/agency-settings');
      return;
    }
    expect(isOwner).toBe(false);
    expect(operations).toBeNull();
    cleanup();
    window.history.replaceState(null, '', '/ops/readiness');
    render(<AuthShell />);
    await screen.findByRole('heading', { name: 'Erişim izni gerekli' });
    expect(window.location.pathname).toBe('/agency-settings/operations');
    expect(fetcher.mock.calls.some(([url]) => url === '/api/ops/readiness')).toBe(false);
  },
);
it('has accessible collapse/mobile disclosure, closes on Escape and navigation', async () => {
  memberPermissions.push('customer.create');
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  render(<AuthShell />);
  const collapse = await screen.findByRole('button', { name: 'Menüyü daralt' });
  fireEvent.click(collapse);
  expect(
    screen.getByRole('button', { name: 'Menüyü genişlet' }).getAttribute('aria-expanded'),
  ).toBe('false');
  const toggle = screen.getByRole('button', { name: 'Menüyü aç' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByRole('menuitem', { name: 'Çıkış Yap' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hesap menüsü' }));
  expect(screen.getByRole('menuitem', { name: 'Çıkış Yap' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'Şifremi değiştir' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  expect(screen.queryByRole('menuitem', { name: 'Çıkış Yap' })).toBeNull();
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('link', { name: 'Müşteriler' }));
  await screen.findByRole('link', { name: 'Yeni Müşteri' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
});
it('removes the shell immediately on session end and never exposes activation navigation', async () => {
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  act(() => document.dispatchEvent(new Event('mayi-session-ended')));
  await screen.findByRole('button', { name: 'Giriş Yap' });
  expect(screen.queryByRole('navigation', { name: 'Ana menü' })).toBeNull();
  cleanup();
  state = 'ACTIVATION';
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yeni şifrenizi belirleyin' });
  expect(screen.queryByRole('navigation', { name: 'Ana menü' })).toBeNull();
});
it('keeps logout CSRF protocol and clears the shell', async () => {
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Yenilemeler' });
  fireEvent.click(await screen.findByRole('button', { name: 'Hesap menüsü' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Çıkış Yap' }));
  await screen.findByRole('button', { name: 'Giriş Yap' });
  await waitFor(() =>
    expect(fetcher.mock.calls.some((call) => call[0] === '/api/auth/logout')).toBe(true),
  );
  expect(screen.queryByRole('navigation', { name: 'Ana menü' })).toBeNull();
});
it('gives a restricted employee a way back from an old claim link without requesting claim data', async () => {
  owner = false;
  window.history.replaceState(null, '', '/claims?file=example');
  render(<AuthShell />);
  await screen.findByText(/Hasar dosyalarını görmek için/);
  expect(screen.getByRole('link', { name: 'Yenilemelere dön' }).getAttribute('href')).toBe(
    '/renewals',
  );
  expect(fetcher.mock.calls.some(([path]) => path.startsWith('/api/claims'))).toBe(false);
});

it('hides menu items the member cannot open', async () => {
  owner = false;
  memberPermissions = ['customer.read', 'renewal.read'];
  try {
    window.history.replaceState(null, '', '/renewals');
    render(<AuthShell />);
    const menu = await screen.findByRole('navigation', { name: 'Ana menü' });
    await screen.findByRole('link', { name: 'Müşteriler' });
    expect(menu.textContent).not.toContain('Hasar Dosyaları');
    expect(menu.textContent).not.toContain('Poliçeler');
    expect(menu.textContent).not.toContain('Personel ve İzinler');
    expect(menu.textContent).not.toContain('Kataloglar');
    expect(menu.textContent).not.toContain('Acente Ayarları');
  } finally {
    memberPermissions = ['customer.read', 'policy.read', 'renewal.read', 'task.read'];
  }
});

it('shows catalog and settings pages to a member who can change them', async () => {
  owner = false;
  memberPermissions = ['renewal.read', 'catalog.manage', 'agency.settings.manage'];
  try {
    window.history.replaceState(null, '', '/renewals');
    render(<AuthShell />);
    const menu = await screen.findByRole('navigation', { name: 'Ana menü' });
    await screen.findByRole('link', { name: 'Kataloglar' });
    expect(menu.textContent).toContain('Acente Ayarları');
    expect(menu.textContent).not.toContain('Müşteriler');
  } finally {
    memberPermissions = ['customer.read', 'policy.read', 'renewal.read', 'task.read'];
  }
});
