// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import {
  render,
  renderHook,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  act,
} from '@testing-library/react';
import { useRenewalResume } from '../src/app/pages/renewals/use-renewal-resume';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router';
import { AccessProvider } from '../src/app/access';
import RenewalListPage from '../src/app/pages/renewals/RenewalListPage';
import RenewalDetailPage from '../src/app/pages/renewals/RenewalDetailPage';
import { istanbulDay, shiftDeadlineDay } from '../src/app/pages/renewals/renewal-deadline';
import CustomerProfilePage from '../src/app/pages/customers/CustomerProfilePage';
import PolicyDetailPage from '../src/app/pages/policies/PolicyDetailPage';
import type { RenewalBrowseDetail } from '../src/shared/renewal-browsing';
import { WorkNavigationProvider } from '../src/app/pages/today-work/work-navigation';
import { customerDetailFixture } from './support/customer-detail-fixture';
import { policyDetailFixture } from './support/policy-detail-fixture';
const children = vi.hoisted(() => ({ quotes: vi.fn(), interactions: vi.fn() }));
vi.mock('../src/app/pages/today-work/RenewalQuotesSection', () => ({
  RenewalQuotesSection: (props: unknown) => {
    children.quotes(props);
    return <p>Şirket teklifleri alanı</p>;
  },
}));
vi.mock('../src/app/pages/today-work/RenewalInteractionsSection', () => ({
  RenewalInteractionsSection: (props: unknown) => {
    children.interactions(props);
    return <p>Görüşmeler alanı</p>;
  },
}));
const item: RenewalBrowseDetail = {
  id: 'r1',
  state: 'CONTACT_PENDING',
  version: 3,
  closedAt: null,
  isOpen: true,
  parentArchived: false,
  customer: { id: 'c1', displayName: 'Örnek Müşteri' },
  policy: {
    id: 'p1',
    number: 'POL-001',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    insurerName: 'Anadolu Sigorta',
    branchName: 'Kasko',
    grossPremiumMinor: 123456,
    currency: 'TRY',
    status: 'ACTIVE',
  },
  phone: null,
  email: null,
  referenceName: 'Abdurrahman',
  insurerCustomerNumber: '000123',
  vehicle: {
    vehicleId: 'v1',
    vehicleVersion: 1,
    details: {
      plate: null,
      brand: 'Ford',
      model: 'Transit',
      modelYear: 2024,
      vin: null,
      engineNumber: '000345',
      registrationSerial: null,
    },
  },
};
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), { status });
const conversation = (renewal = item) => ({
  renewal,
  branches: { available: true, types: [{ label: 'Kasko', count: 1 }] },
  followup: null,
  followupUnavailable: false,
  history: {
    interactions: [],
    lastContactAt: null,
    lastAttemptAt: null,
    customerType: 'INDIVIDUAL',
    companyContacts: [],
  },
});
it('loads the directly opened conversation with just one read for detail, branches, follow-up, and history', async () => {
  const fetcher = vi.fn(async () => response(conversation()));
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals/r1?section=communication');
  await screen.findByRole('list', { name: 'Yürürlükteki branşlar' });
  expect(screen.getByText('Açık takip yok')).toBeTruthy();
  expect(children.interactions.mock.calls.at(-1)?.[0]).toMatchObject({
    initialHistory: conversation().history,
    followupLatest: item.policy.endDate,
  });
  expect(fetcher.mock.calls).toEqual([['/api/renewals/r1/conversation', expect.anything()]]);
});
it.each([
  { grants: [], canRenew: false, canLose: false, canNote: false },
  { grants: ['renewal.close_lost'], canRenew: false, canLose: true, canNote: false },
  {
    grants: ['renewal.close_won', 'interaction.create'],
    canRenew: true,
    canLose: false,
    canNote: true,
  },
])(
  'keeps history available and limits renewal actions to $grants',
  async ({ grants, canRenew, canLose, canNote }) => {
    const fetcher = vi.fn(async () => response(conversation()));
    vi.stubGlobal('fetch', fetcher);
    mount('/renewals/r1?section=note', [
      'renewal.read',
      'customer.read',
      'policy.read',
      'interaction.read',
      ...grants,
    ]);
    await screen.findByText('Görüşmeler alanı');
    expect(children.interactions.mock.calls.at(-1)?.[0]).toMatchObject({
      readOnly: !canNote,
      initialHistory: conversation().history,
    });
    expect(!!screen.queryByRole('button', { name: 'Poliçeyi yenile' })).toBe(canRenew);
    expect(!!screen.queryByRole('button', { name: 'Yenilenmedi olarak kaydet' })).toBe(canLose);
    expect(screen.queryByRole('button', { name: 'Takip' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Teklif geçmişi' })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
function HistoryBack() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>Tarayıcı geri</button>;
}
function mount(url = '/renewals', permissions: string[] | null = null) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AccessProvider owner={false} permissions={permissions}>
        <WorkNavigationProvider>
          <HistoryBack />
          <Routes>
            <Route path="/renewals" element={<RenewalListPage />} />
            <Route path="/renewals/:renewalId" element={<RenewalDetailPage />} />
            <Route path="/customers/:customerId" element={<CustomerProfilePage />} />
            <Route path="/policies/:policyId" element={<PolicyDetailPage />} />
          </Routes>
        </WorkNavigationProvider>
      </AccessProvider>
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  children.quotes.mockClear();
  children.interactions.mockClear();
});
it('shows the active reminder and estimated renewal date separately from the original lost policy', async () => {
  const tomorrow = shiftDeadlineDay(istanbulDay(), 1);
  const next = {
    ...item,
    isOpen: false,
    state: 'LOST',
    nextFollowup: {
      caseId: 'latest',
      dueAt: tomorrow + 'T06:00:00.000Z',
      dateBasis: 'MANUAL',
      cycleDate: shiftDeadlineDay(tomorrow, 30),
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response({ items: [next], nextCursor: null })),
  );
  mount('/renewals?view=NEXT');
  expect((await screen.findByRole('link', { name: 'Takibi aç' })).getAttribute('href')).toBe(
    '/sales-cases/latest',
  );
  expect(screen.getByText('1 gün kaldı')).toBeTruthy();
  expect(screen.getByText('Tahmini')).toBeTruthy();
  expect(screen.queryByText('Yenilenmedi')).toBeNull();
});

it('opens the agency portfolio by expiry and requests contact only when the reader selects it', async () => {
  const opportunity = {
    caseId: 'latest',
    cycleDate: shiftDeadlineDay(istanbulDay(), 5),
    dateBasis: 'MANUAL',
  };
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/customers/c1')
      return response(customerDetailFixture('c1', { phone: '+905550000000' }));
    if (url.includes('view=PORTFOLIO'))
      return response({
        items: [{ ...item, state: 'LOST', isOpen: false, opportunity }],
        nextCursor: null,
      });
    return response({ items: [], nextCursor: null });
  });
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals?view=PORTFOLIO');
  const open = await screen.findByRole('link', { name: 'Çalışmayı aç' });
  expect(open.getAttribute('href')).toBe('/sales-cases/latest');
  expect(screen.getByText('5 gün kaldı')).toBeTruthy();
  expect(screen.getByText('Tahmini')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Örnek Müşteri' }).getAttribute('href')).toBe(
    '/customers/c1',
  );
  expect(fetcher.mock.calls.some(([url]) => url.startsWith('/api/customers/'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Örnek Müşteri telefonunu göster' }));
  await waitFor(() => expect(document.querySelector('a[href="tel:+905550000000"]')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Örnek Müşteri telefonunu gizle' }));
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '0–7 gün' }));
  await waitFor(() => expect(fetcher.mock.calls.at(-1)?.[0]).toContain('from=' + istanbulDay()));
  fireEvent.click(screen.getByRole('button', { name: 'Arama takvimim' }));
  await screen.findByText('Size atanmış açık sonraki dönem takibi yok.');
  expect(fetcher.mock.calls.at(-1)?.[0]).toContain('view=NEXT');
  expect(fetcher.mock.calls.at(-1)?.[0]).not.toContain('from=');
  fireEvent.click(screen.getByRole('button', { name: 'Acente fırsatlarına dön' }));
  await screen.findByRole('link', { name: 'Çalışmayı aç' });
});

it('waits for the renewal window while keeping independent policy entry available', async () => {
  const later = { ...item, renewalAvailableOn: shiftDeadlineDay(istanbulDay(), 1) };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/renewals?'))
        return response({ items: [later], tracking: [], nextCursor: null });
      if (url === '/api/renewals/r1') return response(later);
      return response(null, 404);
    }),
  );
  const list = mount();
  await screen.findByText(/Yenileme .* tarihinde açılır/);
  expect(screen.queryByRole('link', { name: 'Yenile' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Poliçeyi gör' })).toBeTruthy();
  list.unmount();
  mount('/renewals/r1?section=renew');
  const renew = await screen.findByRole('button', { name: 'Poliçeyi yenile' });
  expect((renew as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Bu poliçe için yenileme.*tarihinde açılır/)).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Yenilemeden yeni poliçe oluştur' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Poliçe ekle' }).getAttribute('href')).toBe(
    '/policies/new?customerId=c1',
  );
});

it('uses red only for overdue policies and distinguishes the upcoming date ranges', async () => {
  const today = istanbulDay();
  const dates = [
    { days: -1, label: '1 gün gecikti', tone: 'danger' },
    { days: 0, label: 'Bugün doluyor', tone: 'waiting' },
    { days: 1, label: '1 gün kaldı', tone: 'waiting' },
    { days: 7, label: '7 gün kaldı', tone: 'waiting' },
    { days: 8, label: '8 gün kaldı', tone: 'info' },
    { days: 15, label: '15 gün kaldı', tone: 'info' },
    { days: 16, label: '16 gün kaldı', tone: 'success' },
  ];
  const items = dates.map(({ days }) => ({
    ...item,
    id: `r-${days}`,
    policy: { ...item.policy, endDate: shiftDeadlineDay(today, days) },
  }));
  vi.stubGlobal('fetch', async (url: string) =>
    response(url.startsWith('/api/renewals?') ? { items, nextCursor: null } : { items: [] }),
  );
  mount('/renewals?view=OPEN');
  await screen.findByText('1 gün gecikti');
  for (const { label, tone } of dates) {
    const status = screen.getByText(label);
    expect(status.getAttribute('data-tone')).toBe(tone);
    expect(status.querySelector('svg[aria-hidden="true"]')?.getAttribute('data-tone')).toBe(tone);
  }
  for (const [label, tone] of [
    ['Vadesi geçen', 'danger'],
    ['0–7 gün', 'waiting'],
    ['8–15 gün', 'info'],
    ['16+ gün', 'success'],
  ]) {
    const filter = screen.getByRole('button', { name: label });
    expect(filter.querySelector('svg[aria-hidden="true"]')?.getAttribute('data-tone')).toBe(tone);
  }
});
it('requests the server-filtered page, keeps cursor context and opens a Task-independent detail with its exact return URL', async () => {
  const fetcher = vi.fn(async (url: string) =>
    response(
      url.startsWith('/api/sales-cases?')
        ? { items: [] }
        : url.startsWith('/api/renewals?')
          ? { items: [item], nextCursor: 'bound-cursor' }
          : url === '/api/renewals/r1/conversation'
            ? conversation()
            : item,
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals?view=ALL&q=Örnek');
  fireEvent.click(await screen.findByRole('button', { name: 'Sonraki yenilemeler' }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([url]) => url.includes('cursor=bound-cursor') && url.includes('view=ALL'),
      ),
    ).toBe(true),
  );
  const customerName = await screen.findByRole('link', { name: 'Örnek Müşteri' });
  expect(screen.getByRole('columnheader', { name: 'Takip / durum' })).toBeTruthy();
  expect(screen.getByText('Takip bilgisi görünmüyor')).toBeTruthy();
  expect(screen.queryByText('Takip planlanmadı')).toBeNull();
  const nextAction = screen.getByRole('link', { name: 'Görüşmeyi aç' });
  expect(customerName.getAttribute('href')).toBe('/customers/c1');
  expect(nextAction.getAttribute('href')).toBe('/renewals/r1?section=communication');
  expect(screen.queryByRole('link', { name: 'Teklifler' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Poliçeyi yenile' }).getAttribute('href')).toBe(
    '/renewals/r1?section=renew',
  );
  fireEvent.click(nextAction);
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  expect(screen.getByRole('button', { name: 'Görüşmeler' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  expect(screen.getByText('000123')).toBeTruthy();
  expect(screen.getByText('000345')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Yenilemelere dön' }).getAttribute('href')).toContain(
    'cursor=bound-cursor',
  );
  expect(
    fetcher.mock.calls.every(
      ([url]) =>
        url.startsWith('/api/renewals') ||
        url.startsWith('/api/sales-cases?') ||
        (url.startsWith('/api/customers/') && url.endsWith('/coverage?types=all')),
    ),
  ).toBe(true);
  expect(children.quotes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Teklif geçmişi' }));
  fireEvent.click(screen.getByText('Eski teklif belgeleri'));
  await waitFor(() => expect(children.quotes).toHaveBeenCalled());
  expect(children.quotes.mock.calls.at(-1)?.[0]).toMatchObject({
    renewalId: 'r1',
    renewalVersion: 3,
    renewalOpen: false,
  });
});
it('restores the exact renewal link after browser Back and after confirming draft departure', async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/customers/c1')
      return response(customerDetailFixture('c1', { displayName: item.customer.displayName }));
    if (url.startsWith('/api/renewals?')) return response({ items: [item], nextCursor: null });
    if (url === '/api/renewals/r1') return response(item);
    if (url === '/api/renewals/r1/conversation') return response(conversation());
    return response({ items: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('scrollY', 0);
  const scroll = vi.fn();
  vi.stubGlobal('scrollTo', scroll);
  const listUrl = '/renewals?view=ALL&q=Ornek&from=2026-01-01&cursor=bound-cursor';
  mount(listUrl);
  fireEvent.click(await screen.findByRole('link', { name: /^Örnek Müşteri$/ }));
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  expect(screen.getByRole('link', { name: 'Yenilemelere dön' }).getAttribute('href')).toBe(listUrl);
  fireEvent.click(screen.getByRole('button', { name: 'Tarayıcı geri' }));
  const customer = await screen.findByRole('link', { name: /^Örnek Müşteri$/ });
  await waitFor(() => expect(document.activeElement).toBe(customer));
  screen.getByRole('region', { name: 'Yenileme kayıtları' }).scrollTop = 96;
  vi.stubGlobal('scrollY', 180);
  fireEvent.click(screen.getByRole('link', { name: 'Görüşmeyi aç' }));
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  const { onRiskChange } = children.interactions.mock.calls.at(-1)![0] as {
    onRiskChange: (state: 'draft') => void;
  };
  act(() => onRiskChange('draft'));
  const back = screen.getByRole('link', { name: 'Yenilemelere dön' });
  fireEvent.click(back);
  fireEvent.click(await screen.findByRole('button', { name: 'Bu ekranda kal' }));
  expect(screen.getByRole('heading', { name: 'Örnek Müşteri' })).toBeTruthy();
  fireEvent.click(back);
  vi.stubGlobal('scrollY', 0);
  fireEvent.click(await screen.findByRole('button', { name: 'Taslağı bırak ve ayrıl' }));
  const returnedRow = await screen.findByRole('link', { name: 'Görüşmeyi aç' });
  await waitFor(() => expect(document.activeElement).toBe(returnedRow));
  expect(scroll).toHaveBeenCalledWith(0, 180);
  expect(screen.getByRole('region', { name: 'Yenileme kayıtları' }).scrollTop).toBe(96);
  expect(
    fetcher.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/renewals?')),
  ).toEqual(Array(3).fill('/api' + listUrl + '&limit=20'));
});

it('refreshes a visible list after Istanbul midnight and cancels the timer on exit', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2032-02-28T20:59:59Z'));
    const refresh = vi.fn();
    const view = renderHook(() => useRenewalResume(true, refresh));
    await vi.advanceTimersByTimeAsync(900);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);
    expect(refresh).toHaveBeenCalledTimes(1);
    view.unmount();
    await vi.advanceTimersByTimeAsync(86400000);
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
it('rechecks the filtered portfolio only once on resume and preserves unsubmitted input', async () => {
  let finished = false;
  const fetcher = vi.fn(async (url: string) =>
    response(
      url.startsWith('/api/renewals?') ? { items: finished ? [] : [item], nextCursor: null } : null,
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals?view=OPEN&q=Örnek');
  await screen.findByRole('link', { name: 'Görüşmeyi aç' });
  const search = screen.getByRole('searchbox', { name: 'Müşteri, telefon, plaka veya poliçe no' });
  fireEvent.change(search, { target: { value: '34 AAA 111' } });
  finished = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('online'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.queryByRole('link', { name: 'Görüşmeyi aç' })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  const reads = fetcher.mock.calls
    .map(([url]) => url)
    .filter((url) => url.startsWith('/api/renewals?'));
  expect(reads).toHaveLength(2);
  expect(reads[1]).toBe(reads[0]);
  expect((search as HTMLInputElement).value).toBe('34 AAA 111');
  expect(document.contains(search)).toBe(true);
});
it('returns from the profile and policy to the same renewal section, disclosure and row', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/renewals?')) return response({ items: [item], nextCursor: null });
      if (url === '/api/renewals/r1') return response(item);
      if (url === '/api/renewals/r1/conversation') return response(conversation());
      if (url === '/api/customers/c1')
        return response(customerDetailFixture('c1', { displayName: item.customer.displayName }));
      if (url === '/api/policies/p1') return response(policyDetailFixture('p1'));
      return response(null, 403);
    }),
  );
  mount('/renewals?view=OPEN&q=Örnek');
  fireEvent.click(await screen.findByRole('link', { name: 'Görüşmeyi aç' }));
  await screen.findByRole('heading', { name: item.customer.displayName });
  const details = screen.getByText('Poliçe ve müşteri bilgileri').closest('details')!;
  details.open = true;
  fireEvent.click(screen.getByRole('link', { name: 'Müşteri kartı' }));
  await screen.findByRole('link', { name: 'İletişim' });
  fireEvent.click(screen.getByRole('link', { name: 'İletişim' }));
  fireEvent.click(screen.getByRole('link', { name: 'Görüşmeye dön' }));
  expect(
    (await screen.findByRole('button', { name: 'Görüşmeler' })).getAttribute('aria-pressed'),
  ).toBe('true');
  const card = await screen.findByRole('link', { name: 'Müşteri kartı' });
  await waitFor(() => expect(document.activeElement).toBe(card));
  expect(card.closest('details')?.open).toBe(true);
  fireEvent.click(screen.getByRole('link', { name: 'Mevcut poliçe' }));
  await screen.findByRole('heading', { name: 'POL-p1' });
  fireEvent.click(screen.getByRole('link', { name: 'Yenilemeye dön' }));
  const policy = await screen.findByRole('link', { name: 'Mevcut poliçe' });
  await waitFor(() => expect(document.activeElement).toBe(policy));
  expect(policy.closest('details')?.open).toBe(true);
  expect(screen.getByRole('button', { name: 'Görüşmeler' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  fireEvent.click(screen.getByRole('link', { name: 'Yenilemelere dön' }));
  const open = await screen.findByRole('link', { name: 'Görüşmeyi aç' });
  await waitFor(() => expect(document.activeElement).toBe(open));
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('Örnek');
});
it('retries malformed list and detail responses without dropping filters, cursor or selected record', async () => {
  let listReads = 0;
  let detailReads = 0;
  const fetcher = vi.fn<(url: string, request?: RequestInit) => Promise<Response>>(async (url) => {
    if (url.startsWith('/api/renewals?')) {
      return response({
        items: [
          ++listReads === 1
            ? { ...item, customer: null }
            : { ...item, policy: { ...item.policy, endDate: '2026-02-31' } },
        ],
        nextCursor: null,
      });
    }
    if (url === '/api/renewals/r1/conversation') {
      return response(
        conversation(
          ++detailReads === 1
            ? { ...item, id: 'r2', customer: { id: 'c2', displayName: 'Başka müşteri' } }
            : item,
        ),
      );
    }
    return response({ items: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  const listUrl = '/renewals?view=ALL&q=Ornek&from=2026-01-01&cursor=bound-cursor';
  mount(listUrl);
  const retryList = await screen.findByRole('button', { name: 'Yenilemeleri yeniden yükle' });
  expect(screen.queryByText('Seçtiğiniz filtrelere uygun yenileme bulunamadı.')).toBeNull();
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('Ornek');
  fireEvent.click(retryList);
  await screen.findByText('Tarih kontrolü gerekiyor');
  fireEvent.click(screen.getByRole('link', { name: 'Görüşmeyi aç' }));
  const retryDetail = await screen.findByRole('button', { name: 'Yenilemeyi yeniden yükle' });
  expect(screen.queryByText('Başka müşteri')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Yenileme sonucu' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Yenilemelere dön' }).getAttribute('href')).toBe(listUrl);
  fireEvent.click(retryDetail);
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  expect(screen.getByText('000123')).toBeTruthy();
  const requests = fetcher.mock.calls.map(([url]) => url);
  const exactListRead = '/api' + listUrl + '&limit=20';
  expect(requests.filter((url) => url.startsWith('/api/renewals?'))).toEqual([
    exactListRead,
    exactListRead,
  ]);
  expect(requests.filter((url) => url === '/api/renewals/r1/conversation')).toEqual([
    '/api/renewals/r1/conversation',
    '/api/renewals/r1/conversation',
  ]);
  expect(fetcher.mock.calls.every(([, request]) => !request?.method)).toBe(true);
});

it.each([
  ['OPEN', 'ALL', 'Tüm yenilemelerde ara'],
  ['LOST', 'ALL', 'Tüm yenilemelerde ara'],
  ['ALL', 'ALL', 'Tarih sınırını kaldır'],
  ['NEXT', 'NEXT', 'Tarih sınırını kaldır'],
  ['PORTFOLIO', 'PORTFOLIO', 'Tarih sınırını kaldır'],
])(
  'keeps the original customer and search while widening an empty %s list',
  async (view, next, action) => {
    const fetcher = vi.fn(async (_url: string) => response({ items: [], nextCursor: null }));
    vi.stubGlobal('fetch', fetcher);
    mount('/renewals?customerId=c1&view=' + view + '&q=Ornek&from=2026-12-01&to=2026-12-31');
    fireEvent.click(await screen.findByRole('button', { name: action }));
    const renewals = () => fetcher.mock.calls.filter(([url]) => url.startsWith('/api/renewals?'));
    await waitFor(() => expect(renewals()).toHaveLength(2));
    const params = new URL(renewals()[1]![0], 'https://panel.invalid').searchParams;
    if (view === 'PORTFOLIO' || view === 'OPEN') {
      const tracking = fetcher.mock.calls.filter(([url]) => url.startsWith('/api/sales-cases?'));
      expect(tracking.length).toBe(view === 'PORTFOLIO' ? 2 : 1);
      expect(tracking[0]![0]).toContain('customerId=c1');
    }
    expect(params.get('view')).toBe(next);
    expect(params.get('customerId')).toBe('c1');
    expect(params.get('q')).toBe('Ornek');
    expect(params.has('from') || params.has('to')).toBe(false);
    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'Ornek');
    expect(screen.queryByRole('button', { name: action })).toBeNull();
  },
);
it('drops only a conflicting quick deadline and stale cursor, keeping the customer, dates and search', async () => {
  const fetcher = vi.fn(async (_url: string) => response({ items: [], nextCursor: null }));
  vi.stubGlobal('fetch', fetcher);
  const start = shiftDeadlineDay(istanbulDay(), 45)!;
  const end = shiftDeadlineDay(istanbulDay(), 60)!;
  mount(
    '/renewals?view=PORTFOLIO&customerId=c1&q=Ornek&vade=near&cursor=old&from=' +
      start +
      '&to=' +
      end,
  );
  const useDates = await screen.findByRole('button', { name: 'Girdiğim tarihleri kullan' });
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(useDates);
  await screen.findByText(/Bu sayfada 0 yenileme/);
  const params = new URL(
    fetcher.mock.calls.find(([url]) => url.startsWith('/api/renewals?'))![0],
    'https://panel.invalid',
  ).searchParams;
  expect(Object.fromEntries(params)).toEqual({
    view: 'PORTFOLIO',
    customerId: 'c1',
    q: 'Ornek',
    from: start,
    to: end,
    limit: '20',
  });
  expect(screen.queryByRole('button', { name: 'Girdiğim tarihleri kullan' })).toBeNull();
});
it('applies filters only on submit and resets the old cursor', async () => {
  const fetcher = vi.fn(async (_url: string) => response({ items: [], nextCursor: null }));
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals?cursor=old');
  await screen.findByText(/Bu sayfada 0 yenileme/);
  fireEvent.change(
    screen.getByRole('searchbox', { name: 'Müşteri, telefon, plaka veya poliçe no' }),
    {
      target: { value: 'Yeni müşteri' },
    },
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole('combobox', { name: 'Yenileme durumu' }), {
    target: { value: 'CLOSED' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ara' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(fetcher.mock.calls.at(-1)?.[0]).toContain('view=CLOSED');
  expect(fetcher.mock.calls.at(-1)?.[0]).not.toContain('cursor=old');
});
it.each([false, true])('shows a reversed range locally (opened from URL: %s)', async (direct) => {
  const fetcher = vi.fn(async (_url: string) => response({ items: [], nextCursor: null }));
  vi.stubGlobal('fetch', fetcher);
  mount(direct ? '/renewals?from=2026-12-01&to=2026-11-01' : '/renewals?view=OPEN');
  if (!direct) {
    await screen.findByText(/Bu sayfada 0 yenileme/);
    fireEvent.click(screen.getByText('Filtreler', { exact: true }));
    const start = screen.getByLabelText('Poliçe bitişi — başlangıç');
    fireEvent.change(start, { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Poliçe bitişi — son'), {
      target: { value: '2026-11-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ara' }));
    expect(document.activeElement).toBe(start);
  }
  expect(screen.getByRole('alert').textContent).toContain(
    'Başlangıç tarihi bitiş tarihinden sonra olamaz',
  );
  expect(fetcher).toHaveBeenCalledTimes(direct ? 0 : 2);
});
it('keeps closed renewals read-only while showing their company quotes and policy vehicle snapshot', async () => {
  const closed = {
    ...item,
    state: 'VOIDED' as const,
    isOpen: false,
    closedAt: '2026-11-13T10:00:00.000Z',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      response(
        url === '/api/renewals/r1/conversation'
          ? conversation(closed)
          : url.startsWith('/api/sales-cases?')
            ? { items: [] }
            : closed,
      ),
    ),
  );
  mount('/renewals/r1?section=quotes');
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  expect(screen.getByText('Geçersiz')).toBeTruthy();
  expect(children.quotes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Eski teklif belgeleri'));
  await waitFor(() => expect(children.quotes).toHaveBeenCalled());
  expect(children.quotes.mock.calls.at(-1)?.[0]).toMatchObject({ renewalOpen: false });
  expect(children.interactions).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Görüşmeler' }));
  await waitFor(() =>
    expect(children.interactions.mock.calls.at(-1)?.[0]).toMatchObject({ readOnly: true }),
  );
  expect(screen.queryByRole('link', { name: /görev/i })).toBeNull();
});
it('does not fetch operational children for archived parents or invent a private Task', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response({ ...item, parentArchived: true, isOpen: false })),
  );
  mount('/renewals/r1');
  await screen.findByRole('heading', { name: 'Örnek Müşteri' });
  expect(children.quotes).not.toHaveBeenCalled();
  expect(children.interactions).not.toHaveBeenCalled();
  expect(screen.getByText(/Bu yenilemenin müşteri veya poliçe kaydı işleme kapalı/)).toBeTruthy();
});
it('clears inaccessible details and handles a late401 without ending a newer route session', async () => {
  let release!: (r: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => pending),
  );
  const ended = vi.fn();
  document.addEventListener('mayi-session-ended', ended);
  try {
    const page = mount('/renewals/r1');
    page.unmount();
    await act(async () => release(response(null, 401)));
    expect(ended).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('mayi-session-ended', ended);
  }
  cleanup();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response(null, 404)),
  );
  mount('/renewals/missing');
  await screen.findByRole('alert');
  expect(screen.queryByRole('heading', { name: 'Örnek Müşteri' })).toBeNull();
  expect(children.quotes).not.toHaveBeenCalled();
});

it('opens operation context only on demand and does not fabricate task access from a readable renewal', async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.endsWith('/operation-context') ? response(null, 404) : response(item),
  );
  vi.stubGlobal('fetch', fetcher);
  mount('/renewals/r1');
  await screen.findByRole('heading', { name: item.customer.displayName });
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/operation-context'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Poliçeyi yenile' }));
  await screen.findByText('Bu yenilemenin takip bilgisi alınamadı.');
  expect(screen.queryByRole('button', { name: 'Poliçelendir' })).toBeNull();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/operation-context'))).toHaveLength(1);
});

it('opens one ordered inbox with separate vehicle actions, direct loss and no private task or pricing step', async () => {
  const today = istanbulDay();
  const auto = (id: string, plate: string) => ({
    ...item,
    id,
    policy: { ...item.policy, vehicleLabel: plate, endDate: today },
  });
  const tracking = {
    id: 'outside',
    customerId: 'c1',
    customerName: 'Örnek Müşteri',
    branchName: 'Konut',
    branchId: 'home',
    cycleDate: shiftDeadlineDay(today, -2),
    dateBasis: 'MANUAL',
    manualDay: 1,
    trackingLabel: 'Ev 1',
    plate: null,
    insurerName: null,
    policyNumber: null,
    external: 1,
    origin: 'EXTERNAL',
    vehicleId: null,
  };
  const request = vi.fn(async (url: string) =>
    response(
      url.includes('q=arda')
        ? { items: [], tracking: [], nextCursor: null }
        : {
            items: [auto('a', '34 AAA 11'), auto('b', '06 BBB 22')],
            tracking: [tracking],
            nextCursor: null,
          },
    ),
  );
  vi.stubGlobal('fetch', request);
  mount();
  await screen.findByText('2 gün gecikti');
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/renewals?inbox=1&limit=20']);
  const rows = screen.getAllByRole('row');
  expect(rows).toHaveLength(4);
  expect(rows[1]?.textContent).toContain('Hatırlatma');
  expect(rows[2]?.textContent).toContain('34 AAA 11');
  expect(rows[3]?.textContent).toContain('06 BBB 22');
  expect(screen.getByRole('link', { name: 'Poliçe ekle' }).getAttribute('href')).toBe(
    '/sales-cases/outside',
  );
  expect(
    screen.getAllByRole('link', { name: 'Yenile' }).map((el) => el.getAttribute('href')),
  ).toEqual(['/renewals/a?section=renew', '/renewals/b?section=renew']);
  expect(screen.getAllByRole('link', { name: 'Yenilenmedi' }).at(-1)?.getAttribute('href')).toBe(
    '/renewals/b?section=lost',
  );
  expect(
    screen.queryByText(/Takibi aç|Görüşmeyi aç|Sonraki dönem|Teklif seç|Sıradaki takip/),
  ).toBeNull();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'a' } });
  expect(screen.getByText(/En az iki/)).toBeTruthy();
  fireEvent.change(search, { target: { value: 'arda' } });
  await screen.findByText(/eşleşen açık kayıt bulunamadı/);
  expect(request.mock.calls.at(-1)?.[0]).toContain('q=arda');
  fireEvent.click(screen.getByRole('button', { name: 'Listeye dön' }));
  await screen.findByText('2 gün gecikti');
});
it('offers a retry instead of an empty inbox after failure and can skip older pages', async () => {
  const old = { ...item, policy: { ...item.policy, endDate: shiftDeadlineDay(istanbulDay(), -8) } };
  const read = vi
    .fn(async (url: string) =>
      response(
        url.includes('inbox=today')
          ? { items: [], tracking: [], nextCursor: null }
          : { items: [old], tracking: [], nextCursor: 'later' },
      ),
    )
    .mockResolvedValueOnce(response(null, 500));
  vi.stubGlobal('fetch', read);
  mount();
  await screen.findByRole('alert');
  expect(screen.queryByText(/açık kayıt yok/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Yeniden dene' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Bugüne geç' }));
  await screen.findByText(/açık kayıt yok/);
  expect(read.mock.calls.at(-1)?.[0]).toContain('inbox=today');
});
