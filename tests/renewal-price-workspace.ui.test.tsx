import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import SalesCasePage from '../src/app/pages/sales/SalesCases';
import TodayWorkPage from '../src/app/pages/today-work/TodayWorkPage';
import RenewalDetailPage from '../src/app/pages/renewals/RenewalDetailPage';
const legacy = vi.hoisted(() => vi.fn());
vi.mock('../src/app/pages/today-work/RenewalQuotesSection', () => ({
  RenewalQuotesSection: () => {
    legacy();
    return <p>Önceki teklif işlemleri</p>;
  },
}));
vi.mock('../src/app/pages/today-work/RenewalInteractionsSection', () => ({
  // The call form is replaced; the offer amounts it hosts stay real.
  RenewalInteractionsSection: ({ between }: { between?: import('react').ReactNode }) => (
    <>
      <p>Görüşmeler alanı</p>
      {between}
    </>
  ),
}));
const price = {
  source: 'PRICE_REVISION',
  priceId: 'price1',
  priceVersion: 2,
  revisionId: 'rev2',
  revisionNumber: 2,
  insurerId: 'i1',
  insurerName: 'Anadolu Sigorta',
  amountMinor: 1250050,
  currency: 'TRY',
  createdAt: '2026-11-18T09:00:00.000Z',
  termsNote: null,
  offeredPeriod: null,
};
const work = { id: 'case1', context: 'RENEWAL', renewalId: 'r1', customerId: 'c1', version: 3 };
function setup(
  readonly = false,
  malformed = false,
  empty = false,
  interruptProof = false,
  startingPath = '/renewals/r1',
  currentTaskId = () => 'task1',
  caseDetailGate?: Promise<void>,
) {
  const dueAt = '2026-12-22T09:00:00.000Z';
  const adoption = {
    caseId: 'case1',
    caseVersion: 1,
    taskId: 'task1',
    taskVersion: 1,
    dueAt,
    operationId: '00000000-0000-4000-8000-000000000001',
  };
  const operationId = '00000000-0000-4000-8000-000000000002';
  let exists = !empty;
  let item = empty ? null : price;
  let version = empty ? 1 : work.version;
  let receipt: object | undefined;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let data: unknown;
    if (url.startsWith('/api/tasks/today') || url.startsWith('/api/tasks/task1/context'))
      data = {
        items: [
          {
            renewalId: 'r1',
            renewalVersion: 3,
            customerId: 'c1',
            customerDisplayName: 'Örnek Müşteri',
            customerEmail: null,
            customerPhone: null,
            policyId: 'p1',
            policyNumber: 'POL-001',
            policyEndDate: '2026-12-31',
            taskId: 'task1',
            taskVersion: 1,
            dueAt,
            title: 'Yenileme takibi',
            assigneeMembershipId: 'self',
            renewalAssigneeMembershipId: 'self',
            renewalState: 'CONTACT_PENDING',
            bucket: 'TODAY',
            isUnassigned: false,
          },
        ],
        unassignedItems: [],
        nextCursor: null,
        hasMore: false,
        unassignedNextCursor: null,
        unassignedHasMore: false,
        canSeeUnassigned: false,
        canAssign: false,
        timezone: 'Europe/Istanbul',
        todayLocalDate: '2026-11-26',
        now: '2026-11-26T09:00:00.000Z',
      };
    else if (url === '/api/renewals/r1')
      data = {
        id: 'r1',
        state: readonly ? 'LOST' : 'CONTACT_PENDING',
        version: 3,
        closedAt: readonly ? '2026-11-18T09:00:00.000Z' : null,
        isOpen: !readonly,
        parentArchived: readonly,
        customer: { id: 'c1', displayName: 'Örnek Müşteri' },
        policy: {
          id: 'p1',
          number: 'POL-001',
          startDate: '2026-01-01',
          endDate: '2026-12-31',
          insurerName: 'Anadolu Sigorta',
          branchName: 'Kasko',
          grossPremiumMinor: 1200050,
          currency: 'TRY',
          status: readonly ? 'CANCELLED' : 'ACTIVE',
        },
        phone: null,
        email: null,
        referenceName: null,
        insurerCustomerNumber: '000123',
        vehicle: null,
      };
    else if (url.startsWith('/api/sales-cases?'))
      data = malformed ? { items: 'broken' } : { items: exists ? [{ ...work, version }] : [] };
    else if (url === '/api/catalogs/insurers')
      data = [
        { id: 'i2', name: 'Örnek Sigorta', status: 'ACTIVE', isDefault: true },
        { id: 'i1', name: 'Anadolu Sigorta', status: 'ACTIVE', code: 'ANADOLU' },
      ];
    else if (url === '/api/csrf-token') data = { token: 'test-token' };
    else if (url === '/api/customers/c1/sales-cases' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({
        context: 'RENEWAL',
        renewalId: 'r1',
        expectedVersion: 3,
        expectedPrimaryTaskId: 'task1',
        expectedPrimaryTaskVersion: 1,
      });
      exists = true;
      data = adoption;
    } else if (url === '/api/sales-cases/case1/operations/' + adoption.operationId) data = adoption;
    else if (
      url === '/api/sales-cases/case1/prices' ||
      url === '/api/sales-cases/case1/prices/price1/revisions'
    ) {
      expect(init?.method).toBe('POST');
      const command = JSON.parse(String(init?.body));
      const nextPriceVersion = empty ? 1 : 3;
      const revisionId = 'saved-revision';
      expect(command).toEqual({
        amountMinor: 1562050,
        currency: 'TRY',
        expectedCaseVersion: version,
        termsNote: null,
        offeredPeriod: null,
        ...(empty ? { insurerId: 'i1' } : { expectedPriceVersion: 2 }),
      });
      item = {
        ...price,
        revisionId,
        priceVersion: nextPriceVersion,
        revisionNumber: nextPriceVersion,
        amountMinor: command.amountMinor,
      };
      receipt = {
        operationId,
        caseId: 'case1',
        caseVersion: ++version,
        priceId: item.priceId,
        revisionId,
        priceVersion: nextPriceVersion,
        revisionNumber: nextPriceVersion,
      };
      data = receipt;
    } else if (url === '/api/sales-cases/case1/price-operations/' + operationId) {
      if (interruptProof) {
        interruptProof = false;
        return Response.json({ success: false }, { status: 503 });
      }
      data = receipt;
    } else if (url === '/api/sales-cases/case1/prices/price1/revisions/saved-revision') data = item;
    else if (url === '/api/renewals/r1/operation-context')
      data = {
        renewalId: 'r1',
        renewalVersion: 3,
        customerId: 'c1',
        taskId: currentTaskId(),
        taskVersion: 1,
        dueAt,
      };
    else if (url === '/api/sales-cases/case1') {
      if (caseDetailGate) await caseDetailGate;
      data = {
        ...work,
        version,
        customerName: 'Örnek Müşteri',
        branchName: 'Kasko',
        result: 'CONTACT_PENDING',
      };
    } else if (url.startsWith('/api/sales-cases/case1/prices/price1/history'))
      data = { revisions: [price], hasMore: false, nextCursor: null };
    else if (url.startsWith('/api/sales-cases/case1/prices?'))
      data = { items: item ? [item] : [], canManage: !readonly, hasMore: false, nextCursor: null };
    else throw Error('Unexpected ' + url);
    return Response.json({ success: true, data });
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter initialEntries={[startingPath]}>
      <Routes>
        <Route path="/today-work" element={<TodayWorkPage owner />} />
        <Route path="/sales-cases/:caseId" element={<SalesCasePage />} />
        <Route path="/renewals/:renewalId" element={<RenewalDetailPage />} />
        <Route path="/renewals" element={<p>Yenilemeler listesi</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return fetcher;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  legacy.mockClear();
});
const anadolu = () => screen.findByLabelText<HTMLInputElement>('Anadolu Sigorta');
const posts = (requests: ReturnType<typeof setup>) =>
  requests.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url);
it('shows every company as a row with its saved amount, keeps a typed amount across sections and guards leaving', async () => {
  const fetcher = setup();
  const table = within(await screen.findByRole('form', { name: 'Teklif tutarları' }));
  await table.findByText('Kayıtlı: 12.500,50 ₺');
  expect(table.getByText('Tutar kaydedildi')).toBeTruthy();
  expect(table.getByLabelText('Örnek Sigorta')).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('operation-context'))).toBe(false);
  fireEvent.change(await anadolu(), { target: { value: '14.200,50' } });
  expect(table.getByText('Kaydedilecek: 14.200,50 ₺')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Görüşmeler' }));
  fireEvent.click(screen.getByRole('button', { name: 'Teklifler' }));
  expect((await anadolu()).value).toBe('14.200,50');
  expect(legacy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('link', { name: 'Yenilemelere dön' }));
  await screen.findByRole('button', { name: 'Bu ekranda kal' });
  expect(screen.queryByText('Yenilemeler listesi')).toBeNull();
});
it('reads the saved amounts without waiting for the case detail', async () => {
  let releaseDetail!: () => void;
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  const fetcher = setup(false, false, false, false, '/renewals/r1', () => 'task1', detailGate);
  try {
    await screen.findByText('Kayıtlı: 12.500,50 ₺');
    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls).toContain('/api/sales-cases/case1/prices?limit=50');
  } finally {
    releaseDetail();
  }
});
it('saves the first Anadolu amount, starting the renewal case once, and retries an unconfirmed save safely', async () => {
  const requests = setup(false, false, true, true);
  const input = await anadolu();
  expect(posts(requests)).toEqual([]);
  fireEvent.change(input, { target: { value: '15.620,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText(/Anadolu Sigorta tutarı kaydedilmedi/);
  // The same button retries; the write that already landed is only confirmed, not repeated.
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText('Teklif tutarı kaydedildi.');
  await screen.findByText('Kayıtlı: 15.620,50 ₺');
  expect(posts(requests)).toEqual([
    '/api/customers/c1/sales-cases',
    '/api/sales-cases/case1/prices',
  ]);
});
it('records the next Anadolu amount as a new revision of the existing price', async () => {
  const requests = setup();
  await screen.findByText('Kayıtlı: 12.500,50 ₺');
  fireEvent.change(await anadolu(), { target: { value: '15.620,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText('Teklif tutarı kaydedildi.');
  await screen.findByText('Kayıtlı: 15.620,50 ₺');
  expect(posts(requests)).toEqual(['/api/sales-cases/case1/prices/price1/revisions']);
});
it('refuses an amount that can be read two ways and says how to write it', async () => {
  const requests = setup();
  await screen.findByText('Kayıtlı: 12.500,50 ₺');
  fireEvent.change(await anadolu(), { target: { value: '15.620' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText(/"15.620" iki türlü okunabilir. Binlik ise 15.620,00 ya da 15620 yazın./);
  expect(posts(requests)).toEqual([]);
});
it('keeps cancelled/archived renewal price history readable and exposes no create or update controls', async () => {
  const fetcher = setup(true);
  await screen.findByText('12.500,50 ₺');
  expect(screen.queryByRole('textbox', { name: 'Anadolu Sigorta' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Tutar.* kaydet|Müşteri bunu seçti/ })).toBeNull();
  const details = screen.getByText('Fiyat geçmişi ve ayrıntılı kayıt').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  fireEvent.click(await screen.findByRole('button', { name: 'Fiyat geçmişi' }));
  await screen
    .findByRole('region', { name: 'Anadolu Sigorta fiyat geçmişi' })
    .catch(() => screen.findByRole('heading', { name: 'Anadolu Sigorta · Fiyat geçmişi' }));
  expect(screen.queryByRole('button', { name: 'Fiyatı güncelle' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/history'))).toBe(true);
  expect(legacy).not.toHaveBeenCalled();
});
it('does not create a case or request a private Task when the case-list DTO is malformed', async () => {
  const fetcher = setup(false, true);
  await screen.findByText('Teklif kayıtları yüklenemedi.');
  expect(screen.queryByRole('textbox', { name: 'Anadolu Sigorta' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('operation-context'))).toBe(false);
});

async function openOfferFromCall() {
  fireEvent.click(await screen.findByRole('button', { name: /Görüşmeyi aç.*Örnek Müşteri/ }));
  // Offer amounts are part of the call panel that opens first.
  expect(screen.getByRole('button', { name: 'Görüşme sonrası' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  return anadolu();
}
it('saves an offer amount from a selected call, keeps it across sections and returns to work', async () => {
  const requests = setup(false, false, true, false, '/today-work');
  const input = await openOfferFromCall();
  expect(legacy).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '15.620,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sonuç' }));
  fireEvent.click(screen.getByRole('button', { name: 'Görüşme sonrası' }));
  expect((await anadolu()).value).toBe('15.620,50');
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText('Teklif tutarı kaydedildi.');
  await screen.findByText('Kayıtlı: 15.620,50 ₺');
  expect(posts(requests)).toEqual([
    '/api/customers/c1/sales-cases',
    '/api/sales-cases/case1/prices',
  ]);
  // The cleared state passes through the offer, workspace and page layers before leaving is free.
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Tutarı kaydet' }).hasAttribute('disabled')).toBe(
      true,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  fireEvent.click(screen.getByRole('button', { name: 'Görev listesine dön' }));
  await screen.findByRole('heading', { name: 'Takip listesi' });
});
it('does not start a first offer against a different task that replaced the selected one', async () => {
  let currentTask = 'task1';
  const requests = setup(false, false, true, false, '/today-work', () => currentTask);
  const input = await openOfferFromCall();
  currentTask = 'successor';
  fireEvent.change(input, { target: { value: '15.620,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText(/Teklif kaydı için bu yenilemenin açık takibine erişim gerekiyor/);
  expect((await anadolu()).value).toBe('15.620,50');
  expect(requests.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('uses the shared amount form in the main sales case and keeps confirmation after refreshing the record', async () => {
  const requests = setup(false, false, false, false, '/sales-cases/case1');
  const add = await screen.findByRole('button', { name: 'Yeni teklif tutarı gir' });
  expect(screen.queryByRole('form', { name: 'Teklif kaydı' })).toBeNull();
  fireEvent.click(add);
  const form = within(await screen.findByRole('form', { name: 'Teklif kaydı' }));
  await form.findByText('Anadolu Sigorta', { selector: 'p' });
  expect(screen.queryByRole('heading', { name: 'Şirket fiyatları' })).toBeNull();
  fireEvent.change(form.getByLabelText('Teklif tutarı (TL)'), { target: { value: '15.620,50' } });
  fireEvent.click(form.getByRole('button', { name: 'Tutarı kaydet' }));
  await screen.findByText('15.620,50 ₺', { selector: '.sales-price-amount' });
  expect(screen.getByText('Teklif tutarı kaydedildi.')).toBeTruthy();
  expect(screen.queryByRole('form', { name: 'Teklif kaydı' })).toBeNull();
  expect(
    requests.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url),
  ).toEqual(['/api/sales-cases/case1/prices/price1/revisions']);
});
