// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { PHONE_HINT, phoneProblem } from '../src/shared/phone';
import { istanbulToday } from '../src/shared/customer-profile';
import type { RenewalBrowseDetail } from '../src/shared/renewal-browsing';
import CustomerCreatePage from '../src/app/pages/customers/CustomerCreatePage';
import PolicyListPage from '../src/app/pages/policies/PolicyListPage';
import PolicyDetailPage from '../src/app/pages/policies/PolicyDetailPage';
import { SavedPolicyReceipt } from '../src/app/pages/policies/PolicyNextSteps';
import RenewalListPage from '../src/app/pages/renewals/RenewalListPage';
import RenewalDetailPage from '../src/app/pages/renewals/RenewalDetailPage';
import ClaimsPage from '../src/app/pages/claims/ClaimsPage';
import { WorkNavigationProvider } from '../src/app/pages/today-work/work-navigation';
import { invalidateCsrfToken } from '../src/app/csrf';
import { policyDetailFixture } from './support/policy-detail-fixture';

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), { status });
beforeEach(() => invalidateCsrfToken());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WorkNavigationProvider>
        <Routes>
          <Route path="/customers/new" element={<CustomerCreatePage />} />
          <Route path="/policies" element={<PolicyListPage />} />
          <Route path="/policies/:policyId" element={<PolicyDetailPage />} />
          <Route path="/renewals" element={<RenewalListPage />} />
          <Route path="/renewals/:renewalId" element={<RenewalDetailPage />} />
          <Route path="/claims" element={<ClaimsPage />} />
        </Routes>
      </WorkNavigationProvider>
    </MemoryRouter>,
  );
}
const renewal: RenewalBrowseDetail = {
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
    insurerName: 'Örnek Sigorta',
    branchName: 'Kasko',
    grossPremiumMinor: 123456,
    currency: 'TRY',
    status: 'ACTIVE',
  },
  phone: null,
  email: null,
  referenceName: null,
  insurerCustomerNumber: '000123',
  vehicle: null,
};

describe('phone check', () => {
  it('accepts the usual Turkish and international ways of writing a number', () => {
    for (const ok of [
      '0532 111 22 33',
      '532 111 22 33',
      '+90 532 111 22 33',
      '905321112233',
      '(0212) 555-44-33',
      '+44 20 7946 0958',
      '',
    ])
      expect(phoneProblem(ok), ok).toBeNull();
  });
  it('rejects numbers that cannot be dialled', () => {
    for (const bad of ['123', '0532 111 22', '05321112233444', 'telefon', '+90 532 111 22'])
      expect(phoneProblem(bad), bad).toBe(PHONE_HINT);
  });
});

describe('new customer form', () => {
  function insurersAnd(handler: (url: string) => Response | undefined) {
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/catalogs/insurers')
        return reply([
          { id: 'other', name: 'Başka Sigorta', isDefault: false },
          { id: 'usual', name: 'Her Zamanki Sigorta', isDefault: true },
        ]);
      return handler(url) ?? reply(null, 404);
    });
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  }
  it('leaves the insurer choice to policy creation and does not load the catalog', async () => {
    const fetcher = insurersAnd(() => undefined);
    mount('/customers/new');
    expect(await screen.findByLabelText('Ad')).toBeTruthy();
    expect(screen.queryByLabelText('Sigorta şirketi')).toBeNull();
    expect(fetcher.mock.calls.some(([url]) => url === '/api/catalogs/insurers')).toBe(false);
  });
  it('points to an existing customer with the same phone instead of blocking', async () => {
    const fetcher = insurersAnd((url) =>
      url.startsWith('/api/customers?')
        ? reply({
            items: [
              {
                id: 'existing',
                type: 'INDIVIDUAL',
                displayName: 'Kayıtlı Müşteri',
                archivedAt: null,
                referenceName: null,
                phone: '0532 111 22 33',
              },
            ],
            hasMore: false,
            nextCursor: null,
          })
        : undefined,
    );
    mount('/customers/new');
    fireEvent.change(screen.getByLabelText('Telefon'), { target: { value: '0532 111 22 33' } });
    const note = await screen.findByRole('note', {}, { timeout: 3000 });
    expect(note.textContent).toContain('Bu müşteri zaten kayıtlı olabilir.');
    expect(
      within(note)
        .getByRole('link', { name: /Kayıtlı Müşteri/ })
        .getAttribute('href'),
    ).toBe('/customers/existing');
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('search=05321112233'))).toBe(
      true,
    );
    expect(screen.getByRole('button', { name: 'Müşteriyi kaydet' })).toBeTruthy();
  });
});

describe('policy list views', () => {
  it('shows only policies in force under Yürürlükte and ended ones under Süresi dolan', async () => {
    const fetcher = vi.fn(async (_url: string) =>
      reply({ items: [], hasMore: false, nextCursor: null }),
    );
    vi.stubGlobal('fetch', fetcher);
    mount('/policies');
    const today = istanbulToday();
    const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const policyReads = () =>
      fetcher.mock.calls
        .map(([url]) => new URL(String(url), 'https://example.invalid'))
        .filter((url) => url.pathname === '/api/policies');
    await waitFor(() => expect(policyReads().length).toBeGreaterThan(0));
    const first = policyReads().at(-1)!;
    expect(first.searchParams.get('status')).toBe('ACTIVE');
    expect(first.searchParams.get('endFrom')).toBe(today);
    fireEvent.click(screen.getByRole('button', { name: 'Süresi dolmuş poliçeler' }));
    await waitFor(() => expect(policyReads().at(-1)!.searchParams.get('endTo')).toBe(yesterday));
    expect(policyReads().at(-1)!.searchParams.get('status')).toBe('ACTIVE');
    expect(policyReads().at(-1)!.searchParams.get('endFrom')).toBeNull();
  });
});

describe('renewal follow-up and closure', () => {
  it('keeps open renewals visible regardless of private task state without separate follow-up warnings', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.startsWith('/api/renewals?')
          ? reply({
              items: [
                { ...renewal, followupDueAt: '2026-01-02T09:00:00.000Z', followupKnown: true },
                {
                  ...renewal,
                  id: 'r2',
                  customer: { id: 'c2', displayName: 'Takipsiz Müşteri' },
                  followupKnown: true,
                },
                {
                  ...renewal,
                  id: 'r3',
                  customer: { id: 'c3', displayName: 'Görünmeyen Takip' },
                  followupKnown: false,
                },
              ],
              nextCursor: null,
              tracking: [],
            })
          : reply(null, 404),
      ),
    );
    mount('/renewals');
    expect(await screen.findByText('Takipsiz Müşteri')).toBeTruthy();
    expect(screen.getByText('Örnek Müşteri')).toBeTruthy();
    expect(screen.getByText('Görünmeyen Takip')).toBeTruthy();
    expect(screen.queryByText('Takip planlanmadı')).toBeNull();
    expect(screen.queryByText('Takip gecikti')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Vadesi geçen' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Sıradaki takip' })).toBeNull();
    expect(screen.queryByText('İletişim bekleniyor')).toBeNull();
  });
  it('says why, when and by whom a lost renewal was closed', async () => {
    const lost = {
      ...renewal,
      state: 'LOST' as const,
      isOpen: false,
      closedAt: '2026-11-20T10:00:00.000Z',
      closure: { reason: 'Fiyat yüksek bulundu', note: null, closedByName: 'Deneme Çalışan' },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url === '/api/renewals/r1' ? reply(lost) : reply(null, 404))),
    );
    mount('/renewals/r1?section=renew');
    const facts = await screen.findByText(/Neden: Fiyat yüksek bulundu/);
    expect(facts.textContent).toContain('Kapatan: Deneme Çalışan');
    expect(facts.textContent).toContain('Kapanış:');
  });
});

describe('policy detail', () => {
  it('keeps success but withholds a different customer’s details, retrying only the policy read', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        reply(policyDetailFixture('p1', { customerId: 'c2', policyNumber: 'HIDDEN' })),
      )
      .mockResolvedValueOnce(
        reply(policyDetailFixture('p1', { renewalAvailableOn: '2026-12-02' })),
      );
    vi.stubGlobal('fetch', read);
    render(
      <MemoryRouter>
        <SavedPolicyReceipt policyId="p1" customerId="c1" message="Poliçe kaydedildi." />
      </MemoryRouter>,
    );
    const retry = await screen.findByRole('button', { name: 'Poliçe bilgilerini tekrar getir' });
    expect(screen.getByRole('status').textContent).toContain('Poliçe kaydedildi.');
    expect(screen.queryByText('HIDDEN')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(retry);
    expect((await screen.findByRole('link', { name: 'Müşteri kartı' })).getAttribute('href')).toBe(
      '/customers/c1?section=policies',
    );
    expect(screen.getByText('Yenileme açılışı')).toBeTruthy();
    expect(read.mock.calls.map(([url, options]) => [url, options.method ?? 'GET'])).toEqual([
      ['/api/policies/p1', 'GET'],
      ['/api/policies/p1', 'GET'],
    ]);
  });
  it('does not suggest a renewal window on a cancelled policy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        reply(policyDetailFixture('p1', { renewalAvailableOn: '2026-12-02', status: 'CANCELLED' })),
      ),
    );
    render(
      <MemoryRouter>
        <SavedPolicyReceipt policyId="p1" customerId="c1" />
      </MemoryRouter>,
    );
    await screen.findByRole('link', { name: 'Poliçeyi aç' });
    expect(screen.queryByText('Yenileme açılışı')).toBeNull();
  });
  it('links to the policy’s own renewal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/policies/p1')
          return reply(policyDetailFixture('p1', { policyNumber: 'POL-001' }));
        if (url.startsWith('/api/renewals?'))
          return reply({
            items: [renewal, { ...renewal, id: 'other', policy: { ...renewal.policy, id: 'p9' } }],
            nextCursor: null,
          });
        return reply(null, 404);
      }),
    );
    mount('/policies/p1');
    const link = await screen.findByRole('link', { name: 'Yenilemesi' });
    expect(fetch).toHaveBeenCalledWith(
      '/api/renewals?view=ALL&customerId=c1&policyId=p1&limit=1',
      expect.anything(),
    );
    expect(link.getAttribute('href')).toBe('/renewals/r1?section=communication');
  });
});

describe('claims', () => {
  const claim = {
    id: 'h1',
    policyId: 'p1',
    customerId: 'c1',
    insurerId: 'i1',
    branchId: 'b1',
    customerName: 'Örnek Müşteri',
    policyNumber: 'POL-001',
    insurerName: 'Örnek Sigorta',
    branchName: 'Kasko',
    referenceName: null,
    version: 1,
    lossDate: '2026-11-01',
    fileNumber: '000/001',
    expertName: null,
    expertContact: null,
    status: 'WAITING' as const,
    note: null,
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    parentArchived: false,
  };
  it('marks an open claim that has not moved for weeks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        reply({ items: [claim], nextCursor: null, canManage: false, today: istanbulToday() }),
      ),
    );
    mount('/claims');
    expect(await screen.findByText('20 gündür hareket yok')).toBeTruthy();
  });
  it('finds the policy for a new claim by the customer’s name', async () => {
    const policy = policyDetailFixture('p1', { policyNumber: 'POL-001', endDate: '2026-12-31' });
    const fetcher = vi.fn(async (path: string) => {
      const url = new URL(path, 'https://example.invalid');
      if (url.pathname === '/api/claims')
        return reply({ items: [], nextCursor: null, canManage: true, today: istanbulToday() });
      if (url.pathname === '/api/catalogs/selectable') return reply({ branches: [] });
      if (url.pathname === '/api/customers')
        return reply({
          items: [
            {
              id: 'c1',
              type: 'INDIVIDUAL',
              displayName: 'Örnek Müşteri',
              archivedAt: null,
              referenceName: null,
            },
          ],
          hasMore: false,
          nextCursor: null,
        });
      if (url.pathname === '/api/policies')
        return reply({
          items: url.searchParams.get('customerId') === 'c1' ? [policy] : [],
          hasMore: false,
          nextCursor: null,
        });
      return reply(null, 404);
    });
    vi.stubGlobal('fetch', fetcher);
    mount('/claims');
    fireEvent.click(await screen.findByRole('button', { name: 'Yeni hasar kaydı' }));
    const form = await screen.findByRole('form', { name: 'Hasar için poliçe ara' });
    fireEvent.change(within(form).getByLabelText('Müşteri adı veya poliçe numarası ile ara'), {
      target: { value: 'Örnek' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Ara' }));
    const matches = await screen.findByRole('group', { name: 'Eşleşen müşteriler' });
    fireEvent.click(within(matches).getByRole('button', { name: 'Örnek Müşteri' }));
    expect(await screen.findByRole('option', { name: /POL-001/ })).toBeTruthy();
    expect(screen.getByText('Seçili müşteri:')).toBeTruthy();
    const policySearches = fetcher.mock.calls
      .map(([path]) => new URL(String(path), 'https://example.invalid'))
      .filter((url) => url.pathname === '/api/policies');
    expect(policySearches.every((url) => url.searchParams.get('search') !== 'Örnek')).toBe(true);
  });
});
