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
const fetcher = vi.fn(async (path: string) => {
  if (path === '/api/auth/session')
    return reply({ state, email: 'staff@demo.invalid', isOwner: owner });
  if (path.endsWith('csrf-token')) return reply({ token: 'synthetic-csrf' });
  if (path.startsWith('/api/tasks/today')) return reply(workPage);
  if (path.startsWith('/api/customers'))
    return reply({ items: [], hasMore: false, nextCursor: null });
  if (path.startsWith('/api/personnel')) return reply({ personnel: [], nextCursor: null });
  return reply({});
});
beforeEach(() => {
  owner = false;
  state = 'NORMAL';
  window.history.replaceState(null, '', '/');
  fetcher.mockClear();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('opens an operational overview with one bounded authorized queue request', async () => {
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  expect((await screen.findByRole('link', { name: 'Müşteriler' })).getAttribute('href')).toBe(
    '/customers',
  );
  expect(
    (await screen.findByRole('button', { name: 'Tüm takipleri aç' })).getAttribute('aria-haspopup'),
  ).toBe('dialog');
  expect(screen.queryByText(/M1-T01|FAIL-CLOSED|INDIVIDUAL|Sistem Temeli/)).toBeNull();
  await screen.findByText('Size atanmış açık takip yok.');
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    '/api/auth/session',
    '/api/tasks/today?limit=20',
  ]);
  expect(screen.queryByRole('menuitem', { name: 'Çıkış Yap' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hesap menüsü' }));
  expect(screen.getByText('staff@demo.invalid')).toBeTruthy();
});
it('uses the shared breadcrumb to return home', async () => {
  window.history.replaceState(null, '', '/today-work');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Takip kuyruğu' });
  const breadcrumb = screen.getByRole('navigation', { name: 'Bulunduğunuz bölüm' });
  expect(
    within(breadcrumb).getByRole('link', { name: 'Yenilemeler bölümüne dön' }).getAttribute('href'),
  ).toBe('/renewals');
  fireEvent.click(within(breadcrumb).getByRole('link', { name: 'Çalışma alanı' }));
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  expect(window.location.pathname).toBe('/');
});
it('returns an older workload URL to the overview without requesting statistics', async () => {
  window.history.replaceState(null, '', '/workload');
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  expect(window.location.pathname).toBe('/');
  expect(screen.queryByText('İş yükü özeti')).toBeNull();
  expect(fetcher.mock.calls.every(([url]) => !url.includes('/statistics'))).toBe(true);
});
it('shows a recoverable overview failure and retries the same bounded owner queue', async () => {
  owner = true;
  fetcher.mockImplementationOnce(async () =>
    reply({ state, email: 'owner@demo.invalid', isOwner: true }),
  );
  fetcher.mockImplementationOnce(async () => reply({}, 503));
  render(<AuthShell />);
  await screen.findByRole('heading', { name: 'Kayıtlar açılamadı' });
  fireEvent.click(screen.getByRole('button', { name: 'Yeniden dene' }));
  await screen.findByText('Görüntülenecek yenileme takibi yok.');
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
    '/api/auth/session',
    '/api/tasks/today?limit=20&unified=true',
    '/api/tasks/today?limit=20&unified=true',
  ]);
});
it('puts the earliest urgent task first and opens its authorized assignment section', async () => {
  owner = true;
  fetcher.mockImplementationOnce(async () =>
    reply({ state, email: 'owner@demo.invalid', isOwner: true }),
  );
  fetcher.mockImplementationOnce(async () =>
    reply({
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
    }),
  );
  render(<AuthShell />);
  const renewals = within(await screen.findByRole('region', { name: 'Öncelikli yenilemeler' }));
  const [overdue, today, upcoming] = renewals.getAllByRole('listitem');
  if (!overdue || !today || !upcoming) throw new Error('Expected all three renewal rows');
  const lead = within(overdue);
  expect(lead.getByText('Deniz Yılmaz')).toBeTruthy();
  expect(lead.getByText('Geciken')).toBeTruthy();
  expect(lead.getByText('Atanmamış')).toBeTruthy();
  expect(lead.getByRole('link', { name: /Sorumlu ata/ }).getAttribute('href')).toBe(
    '/today-work?task=old&queue=WORK&work=task',
  );
  expect(within(today).getByText('Ece Kaya')).toBeTruthy();
  expect(within(today).getByText('13:00')).toBeTruthy();
  expect(within(upcoming).getByText('Mert Demir')).toBeTruthy();
  expect(screen.getByText('Daha fazla takip var.')).toBeTruthy();
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
    '/api/auth/session',
    '/api/tasks/today?limit=20&unified=true',
  ]);
});
it('surfaces the next authorized upcoming task when there is nothing due today', async () => {
  fetcher.mockImplementationOnce(async () =>
    reply({ state, email: 'staff@demo.invalid', isOwner: false }),
  );
  fetcher.mockImplementationOnce(async () =>
    reply({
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
    }),
  );
  render(<AuthShell />);
  const lead = within(await screen.findByRole('region', { name: 'Bana atanan takipler' }));
  expect(lead.getByText('Yaklaşan')).toBeTruthy();
  expect(lead.getByRole('link', { name: /Görüşmeyi aç/ }).getAttribute('href')).toBe(
    '/today-work?task=later&queue=WORK&work=communication',
  );
  expect(lead.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByRole('link', { name: 'İşletim durumu' })).toBeNull();
});
it('opens a focused conversation from the overview and returns to it explicitly', async () => {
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
  render(<AuthShell />);
  const conversation = await screen.findByRole('link', { name: /Görüşmeyi aç/ });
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
  const communication = screen.getByRole('region', { name: 'İletişim' });
  expect(within(toolbar).getByRole('button', { name: 'İletişim', pressed: true })).toBeTruthy();
  expect(
    await within(communication).findByRole('button', { name: 'İletişim kaydı ekle' }),
  ).toBeTruthy();
  expect(branches.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    toolbar.compareDocumentPosition(communication) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Genel Bakış’a dön' }));
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  expect(window.location.pathname).toBe('/');
});
it('navigates the existing customer workflow with browser history and direct-link refresh', async () => {
  window.history.replaceState(null, '', '/customers');
  render(<AuthShell />);
  await screen.findByRole('link', { name: 'Yeni Müşteri' });
  fireEvent.click(screen.getByRole('link', { name: 'Genel Bakış' }));
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  expect(window.location.pathname).toBe('/');
  await act(async () => {
    window.history.back();
  });
  await screen.findByRole('link', { name: 'Yeni Müşteri' });
  expect(window.location.pathname).toBe('/customers');
  await act(async () => {
    window.history.forward();
  });
  await screen.findByRole('heading', { name: 'Genel Bakış' });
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
  expect(screen.getByRole('link', { name: 'Acente Ayarları' })).toBeTruthy();
  expect(fetcher.mock.calls.some((call) => call[0].startsWith('/api/personnel'))).toBe(false);
});
it('provides separate OWNER management navigation and real personnel page', async () => {
  owner = true;
  render(<AuthShell />);
  fireEvent.click(await screen.findByRole('link', { name: 'Personel ve İzinler' }));
  await screen.findByRole('button', { name: 'Personel oluştur' });
  expect(window.location.pathname).toBe('/personnel');
});
it('has accessible collapse/mobile disclosure, closes on Escape and navigation', async () => {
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
  await screen.findByRole('heading', { name: 'Genel Bakış' });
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
  await screen.findByRole('heading', { name: 'Genel Bakış' });
  fireEvent.click(await screen.findByRole('button', { name: 'Hesap menüsü' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Çıkış Yap' }));
  await screen.findByRole('button', { name: 'Giriş Yap' });
  await waitFor(() =>
    expect(fetcher.mock.calls.some((call) => call[0] === '/api/auth/logout')).toBe(true),
  );
  expect(screen.queryByRole('navigation', { name: 'Ana menü' })).toBeNull();
});
