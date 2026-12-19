import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useNavigate, type InitialEntry } from 'react-router';
import { AccessProvider } from '../src/app/access';
import PolicyFormPage from '../src/app/pages/policies/PolicyFormPage';
import PolicyListPage from '../src/app/pages/policies/PolicyListPage';
import PolicyDetailPage from '../src/app/pages/policies/PolicyDetailPage';
import PolicyLegacyPage from '../src/app/pages/policies/PolicyLegacyPage';
import CustomerProfilePage from '../src/app/pages/customers/CustomerProfilePage';
import { customerDetailFixture } from './support/customer-detail-fixture';
import { policyDetailFixture } from './support/policy-detail-fixture';
import { Sidebar } from '../src/app/components/layout/Sidebar';
import { WorkNavigationProvider } from '../src/app/pages/today-work/work-navigation';
const policy = (id = 'a') => ({
  ...policyDetailFixture(id, {
    customerId: 'customer',
    customer: { id: 'customer', displayName: 'Yetkili Müşteri' },
  }),
  policyNumber: `POL-${id}`,
  customerId: 'customer',
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  grossPremiumMinor: 123456,
  currency: 'TRY',
  status: 'ACTIVE',
  archivedAt: null,
  installmentCount: 3,
  labels: {
    customerDisplayName: 'Yetkili Müşteri',
    productName: 'Birleşik Kasko',
    branchName: 'Kasko',
    insurerName: 'Yetkili Sigortacı',
    plate: '34 DFL 537',
  },
  identityValue: 'PROTECTED-IDENTITY',
  healthData: 'PROTECTED-HEALTH',
  assigneeMembershipId: 'PROTECTED-PERSONNEL',
});
const response = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify({
      success: status < 400,
      data,
      ...(status >= 400 ? { error: { message: 'unsafe SQL diagnostic' } } : {}),
    }),
    { status },
  );
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function HistoryBack() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>Tarayıcı geri</button>;
}
function mount(path: InitialEntry = '/policies', permissions: string[] | null = null) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AccessProvider permissions={permissions} owner={false}>
        <WorkNavigationProvider>
          <Link to="/policies/b">Diğer poliçe</Link>
          <HistoryBack />
          <Routes>
            <Route path="/policies" element={<PolicyListPage />} />
            <Route path="/policies/new" element={<PolicyFormPage />} />
            <Route path="/policies/:policyId/edit" element={<PolicyFormPage />} />
            <Route path="/policies/:policyId" element={<PolicyDetailPage />} />
            <Route path="/policies/legacy" element={<PolicyLegacyPage />} />
            <Route path="/customers/:customerId" element={<CustomerProfilePage />} />
          </Routes>
        </WorkNavigationProvider>
      </AccessProvider>
    </MemoryRouter>,
  );
}
it('shows only the available policy actions without fetching the staff directory', async () => {
  const fetcher = vi.fn(async (url: string) => response(url === '/api/policies/a' ? policy() : []));
  vi.stubGlobal('fetch', fetcher);
  mount('/policies/a?section=management', ['policy.read', 'policy.update', 'customer.read']);
  await screen.findByRole('link', { name: 'İptal ve kayıt düzeltme' });
  expect(screen.getByRole('button', { name: 'Poliçeyi iptal et' })).toBeTruthy();
  expect(screen.queryByText('Poliçe sorumlusu')).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes('assignment-options'))).toBe(false);
});
it('keeps policy creation and changes out of a read-only session including direct routes', async () => {
  const read = ['customer.read', 'policy.read'];
  const fetcher = vi.fn(async (url: string) =>
    response(
      url.startsWith('/api/policies?')
        ? { items: [policy()], nextCursor: null, hasMore: false }
        : policy(),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const list = mount('/policies', read);
  const link = await screen.findByRole('link', { name: /POL-a/ });
  expect(screen.queryByRole('link', { name: 'Yeni poliçe' })).toBeNull();
  fireEvent.click(link);
  await screen.findByRole('heading', { name: 'POL-a' });
  expect(screen.queryByRole('link', { name: 'Poliçeyi düzenle' })).toBeNull();
  list.unmount();
  const management = mount('/policies/a?section=management', read);
  await screen.findByText('Bu poliçede yönetim işlemi yapma yetkiniz yok.');
  expect(screen.queryByRole('button', { name: 'Poliçeyi iptal et' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes('assignment-options'))).toBe(false);
  management.unmount();
  fetcher.mockClear();
  for (const path of ['/policies/new', '/policies/a/edit']) {
    const form = mount(path, read);
    expect((await screen.findByRole('alert')).textContent).toContain('yetkiniz yok');
    expect(screen.queryByRole('form')).toBeNull();
    form.unmount();
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it('retries an exact number in cancelled policies without dropping filters or carrying an old cursor', async () => {
  const fetcher = vi.fn(async (url: string) => {
    const params = new URL(url, 'https://synthetic.invalid').searchParams;
    return response({
      items:
        params.get('status') === 'CANCELLED' ? [{ ...policy('iptal'), status: 'CANCELLED' }] : [],
      hasMore: false,
      nextCursor: null,
    });
  });
  vi.stubGlobal('fetch', fetcher);
  mount('/policies?search=POL-iptal&endFrom=2026-01-01&cursor=previous');
  const retry = await screen.findByRole('button', { name: 'İptal edilenlerde ara' });
  expect(screen.getByText(/Aranan görünüm/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await screen.findByRole('link', { name: 'POL-iptal' });
  const request = new URL(fetcher.mock.calls.at(-1)![0], 'https://synthetic.invalid').searchParams;
  expect(request.get('status')).toBe('CANCELLED');
  expect(request.get('search')).toBe('POL-iptal');
  expect(request.get('endFrom')).toBe('2026-01-01');
  expect(request.has('cursor')).toBe(false);
});
it.each(['/policies/a', '/policies/legacy'])('keeps the policy sidebar active at %s', (path) => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar
        owner
        collapsed={false}
        mobileOpen={false}
        onCollapse={() => {}}
        onClose={() => {}}
        sidebarRef={{ current: null }}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Poliçeler' }).getAttribute('aria-current')).toBe('page');
});
it('requests strict pageSize and default end-date order; renders only list DTO fields with exact minor money', async () => {
  const fetcher = vi.fn(async (_url: string) =>
    response({
      items: [
        policy(),
        {
          ...policy('big'),
          grossPremiumMinor: Number.MAX_SAFE_INTEGER,
          archivedAt: '2026-02-01',
          status: 'CANCELLED',
        },
      ],
      hasMore: false,
      nextCursor: null,
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  mount();
  await screen.findByRole('link', { name: 'POL-a' });
  expect(fetcher.mock.calls[0]![0]).toContain('pageSize=20');
  expect(fetcher.mock.calls[0]![0]).toContain('sort=end_date_asc');
  expect(screen.getByText('1.234,56 ₺')).toBeTruthy();
  expect(screen.getByText('90.071.992.547.409,91 ₺')).toBeTruthy();
  expect(within(screen.getByRole('row', { name: /POL-big/ })).getByText('İptal')).toBeTruthy();
  expect(screen.getByText('İşleme kapalı')).toBeTruthy();
  expect(screen.queryByText('Sigorta Şirketi')).toBeNull();
  expect(screen.getAllByRole('link', { name: 'Yetkili Müşteri' })).toHaveLength(2);
  expect(screen.getAllByText('Birleşik Kasko')).toHaveLength(2);
  expect(screen.getAllByText('Yetkili Sigortacı')).toHaveLength(2);
  expect(screen.getAllByText('34 DFL 537')).toHaveLength(2);
  expect(fetcher.mock.calls[0]![0]).toContain('includeLabels=true');
  expect(document.body.textContent).not.toContain('PROTECTED-');
  expect(screen.getByRole('link', { name: 'POL-a' }).getAttribute('href')).toBe('/policies/a');
});
it('switches active/cancelled/all views through server filters and drops an old cursor', async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      return response({ items: [policy()], hasMore: true, nextCursor: 'next-page' });
    }),
  );
  mount();
  await screen.findByText('POL-a');
  expect(urls.at(-1)).toContain('status=ACTIVE');
  fireEvent.click(screen.getByRole('button', { name: 'Sonraki sayfa' }));
  await waitFor(() => expect(urls.at(-1)).toContain('cursor='));
  fireEvent.click(screen.getByRole('button', { name: 'İptal edilenler' }));
  await waitFor(() => expect(urls.at(-1)).toContain('status=CANCELLED'));
  expect(urls.at(-1)).not.toContain('cursor=');
  fireEvent.click(screen.getByRole('button', { name: 'Tümü' }));
  await waitFor(() =>
    expect(new URL(urls.at(-1)!, 'https://local.invalid').searchParams.has('status')).toBe(false),
  );
  expect(screen.queryByRole('link', { name: 'Poliçe işlemleri (klasik)' })).toBeNull();
});
it('does not substitute unapproved customer detail fields when the list label is unavailable', async () => {
  const row = policy();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      response({
        items: [{ ...row, labels: { ...row.labels, customerDisplayName: null, plate: null } }],
        hasMore: false,
        nextCursor: null,
      }),
    ),
  );
  mount();
  await screen.findByText('POL-a');
  expect(screen.getByText('Müşteri bilgisi kullanılamıyor')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Yetkili Müşteri' })).toBeNull();
  expect(screen.queryByText('34 DFL 537')).toBeNull();
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
});
it('retries the exact failed cursor and resets it when applying search/status/date/sort filters', async () => {
  const urls: string[] = [];
  let next = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('cursor='))
        return ++next === 1
          ? response({ items: [null], hasMore: false, nextCursor: null })
          : response({ items: [policy('next')], hasMore: false, nextCursor: null });
      return response({ items: [policy()], hasMore: true, nextCursor: 'opaque+cursor=' });
    }),
  );
  mount();
  await screen.findByText('POL-a');
  fireEvent.click(screen.getByRole('button', { name: 'Sonraki sayfa' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Yeniden dene' }));
  await screen.findByText('POL-next');
  expect(urls[1]).toBe(urls[2]);
  expect(screen.queryByText('POL-a')).toBeNull();
  fireEvent.change(screen.getByLabelText('Poliçe numarası'), { target: { value: 'ABC' } });
  fireEvent.click(screen.getByText('Filtreler', { exact: true }));
  fireEvent.change(screen.getByLabelText('Eşleştirme'), { target: { value: 'prefix' } });
  fireEvent.click(screen.getByRole('button', { name: 'Geçersiz kayıtlar' }));
  fireEvent.change(screen.getByLabelText('İlk vade'), { target: { value: '2026-01-01' } });
  fireEvent.change(screen.getByLabelText('Son vade'), { target: { value: '2026-12-31' } });
  fireEvent.change(screen.getByLabelText('Sıralama'), { target: { value: 'end_date_desc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Filtreleri uygula' }));
  await screen.findByText('POL-a');
  const last = urls.at(-1)!;
  expect(last).toContain('search=ABC');
  expect(last).toContain('searchMode=prefix');
  expect(last).toContain('status=VOIDED');
  expect(last).toContain('endFrom=2026-01-01');
  expect(last).not.toContain('cursor=');
});
it('searches by prefix as the user types and ignores a late result from an earlier number', async () => {
  let releaseEarlierResult!: (value: Response) => void;
  let earlierSignal: AbortSignal | null | undefined;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const query = new URL(url, 'https://synthetic.invalid').searchParams;
    if (query.get('search') === 'POL-A') {
      earlierSignal = init?.signal;
      return new Promise<Response>((resolve) => {
        releaseEarlierResult = resolve;
      });
    }
    const item = query.get('search') === 'POL-B' ? policy('b') : policy();
    return response({ items: [item], hasMore: false, nextCursor: null });
  });
  vi.stubGlobal('fetch', fetcher);
  mount();
  await screen.findByRole('link', { name: 'POL-a' });
  const search = screen.getByLabelText('Poliçe numarası');
  fireEvent.change(search, { target: { value: 'POL-A' } });
  await waitFor(() => expect(earlierSignal).toBeTruthy());
  fireEvent.change(search, { target: { value: 'POL-B' } });
  expect(screen.getByRole('status').textContent).toContain('Poliçeler aranıyor');
  await screen.findByRole('link', { name: 'POL-b' });
  expect(fetcher.mock.calls.at(-1)?.[0]).toContain('searchMode=prefix');
  expect(earlierSignal?.aborted).toBe(true);
  await act(async () =>
    releaseEarlierResult(response({ items: [policy('eski')], hasMore: false, nextCursor: null })),
  );
  expect(screen.queryByRole('link', { name: 'POL-eski' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Temizle' }));
  await screen.findByRole('link', { name: 'POL-a' });
  expect(document.activeElement).toBe(search);
});
it('keeps list context while retrying a detail response for the wrong policy', async () => {
  let detailReads = 0;
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
    if (url.startsWith('/api/policies?'))
      return response({ items: [policy()], hasMore: false, nextCursor: null });
    if (url === '/api/policies/a') return response(++detailReads === 1 ? policy('b') : policy());
    return response([]);
  });
  vi.stubGlobal('fetch', fetcher);
  const listUrl = '/policies?search=POL&searchMode=prefix&cursor=opaque%2Bcursor%3D';
  mount(listUrl);
  fireEvent.click(await screen.findByRole('link', { name: 'POL-a' }));
  const retry = await screen.findByRole('button', { name: 'Yeniden dene' });
  expect(screen.queryByText('POL-b')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Poliçeyi düzenle' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Poliçe listesine dön' }).getAttribute('href')).toBe(
    listUrl,
  );
  fireEvent.click(retry);
  await screen.findByRole('heading', { name: 'POL-a' });
  expect(detailReads).toBe(2);
  expect(fetcher.mock.calls.every(([, init]) => !init?.method)).toBe(true);
});
it('returns to the activated policy on the same filtered page through the link and browser Back', async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.startsWith('/api/policies?'))
      return response({ items: [policy(), policy('b')], hasMore: false, nextCursor: null });
    if (url === '/api/policies/a') return response(policy());
    if (url === '/api/policies/b') return response(policy('b'));
    return response([]);
  });
  vi.stubGlobal('fetch', fetcher);
  const scroll = vi.fn();
  vi.stubGlobal('scrollTo', scroll);
  mount('/policies?search=POL&searchMode=prefix&cursor=page2');
  const first = await screen.findByRole('link', { name: 'POL-a' });
  const advanced = screen.getByText('Filtreler', { exact: true }).closest('details')!;
  advanced.open = true;
  screen.getByRole('region', { name: 'Poliçe listesi' }).scrollLeft = 41;
  vi.stubGlobal('scrollY', 200);
  fireEvent.click(first);
  await screen.findByRole('heading', { name: 'POL-a' });
  vi.stubGlobal('scrollY', 0);
  fireEvent.click(screen.getByRole('link', { name: 'Poliçe listesine dön' }));
  const restored = await screen.findByRole('link', { name: 'POL-a' });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(scroll).toHaveBeenCalledWith(0, 200);
  expect(screen.getByRole('region', { name: 'Poliçe listesi' }).scrollLeft).toBe(41);
  expect(screen.getByText('Filtreler', { exact: true }).closest('details')?.open).toBe(true);
  fireEvent.click(screen.getByRole('link', { name: 'POL-b' }));
  await screen.findByRole('heading', { name: 'POL-b' });
  fireEvent.click(screen.getByRole('button', { name: 'Tarayıcı geri' }));
  const second = await screen.findByRole('link', { name: 'POL-b' });
  await waitFor(() => expect(document.activeElement).toBe(second));
  const listReads = fetcher.mock.calls
    .map(([url]) => url)
    .filter((url) => url.startsWith('/api/policies?'));
  expect(listReads).toHaveLength(3);
  expect(new Set(listReads).size).toBe(1);
  expect(listReads[0]).toContain('cursor=page2');
});
it('shows full authorized historical detail without identity/health/personnel data or document viewer', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      response({
        ...policy(),
        archivedAt: '2026-02-01',
        status: 'VOIDED',
        archiveReason: 'HISTORICAL_RECORD',
      }),
    ),
  );
  mount('/policies/a');
  await screen.findByRole('heading', { name: 'POL-a' });
  for (const text of ['Sigorta Şirketi', 'Ürün', 'Branş', 'Kart', '1.234,56 ₺'])
    expect(screen.getByText(text, { selector: 'dd' })).toBeTruthy();
  expect(screen.getByText(/Geçersiz · Bu poliçe yalnız görüntülenebilir/)).toBeTruthy();
  expect(screen.getByText('İşleme kapalı')).toBeTruthy();
  expect(screen.queryByText(/HISTORICAL_RECORD/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Yetkili Müşteri' }).getAttribute('href')).toBe(
    '/customers/customer',
  );
  expect(screen.queryByRole('link', { name: 'Poliçe işlemleri (klasik)' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Hasar dosyaları' }).getAttribute('href')).toBe(
    '/claims?policyId=a',
  );
  expect(document.body.textContent).not.toContain('PROTECTED-');
  expect(screen.queryByText('Belgeler')).toBeNull();
});
it('loads read-only related sections on demand and formats negative endorsement minor amounts exactly', async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      return response(
        url.endsWith('/parties')
          ? [
              {
                id: 'party',
                customerDisplayName: 'Sigortalı Adı',
                role: 'INSURED',
                status: 'INACTIVE',
                identityValue: 'PROTECTED-IDENTITY',
              },
            ]
          : url.endsWith('/amendments')
            ? [
                {
                  id: 'amend',
                  externalReference: 'ZEYL-1',
                  effectiveDate: '2026-05-01',
                  description: 'Tarihsel zeyil',
                  premiumDifferenceMinor: -50,
                  currency: 'TRY',
                },
              ]
            : url.endsWith('/external-references')
              ? [{ id: 'ref', sourceNamespace: 'Kaynak', externalKey: 'REF-1' }]
              : policy(),
      );
    }),
  );
  mount('/policies/a');
  await screen.findByRole('heading', { name: 'POL-a' });
  // The renewal shortcut asks for this customer's renewals; every other section waits until opened.
  expect(urls.filter((url) => !url.startsWith('/api/renewals?'))).toEqual(['/api/policies/a']);
  const other = screen.getByText('Diğer işlemler');
  expect(other.closest('details')?.hasAttribute('open')).toBe(false);
  expect(other.closest('details')?.textContent).toContain('Zeyiller');
  expect(other.closest('details')?.textContent).toContain('Sigortalılar ve lehtarlar');
  fireEvent.click(other);
  fireEvent.click(screen.getByRole('link', { name: 'Sigortalılar ve lehtarlar' }));
  await screen.findByText('Sigortalı Adı');
  expect(screen.getByText('Sigortalı · Pasif')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Zeyiller (poliçe değişiklikleri)' }));
  await screen.findByText('-0,50 ₺');
  expect(other.closest('details')?.hasAttribute('open')).toBe(true);
  fireEvent.click(screen.getByRole('link', { name: 'Harici kayıt numaraları' }));
  await screen.findByText('REF-1');
  expect(
    screen.getByRole('link', { name: 'Harici kayıt numaraları' }).getAttribute('aria-current'),
  ).toBe('page');
  expect(document.body.textContent).not.toContain('PROTECTED-');
});
it('suppresses late detail data after rapid policy switching and hides the old page immediately', async () => {
  let release!: (r: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('/a')
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(response(policy('b'))),
    ),
  );
  mount('/policies/a');
  fireEvent.click(screen.getByRole('link', { name: 'Diğer poliçe' }));
  await screen.findByRole('heading', { name: 'POL-b' });
  await act(async () => release(response(policy())));
  expect(screen.queryByText('POL-a')).toBeNull();
});
it.each([200, 401])(
  'suppresses a late related response/status %i when the loaded policy is replaced',
  async (status) => {
    let release!: (r: Response) => void;
    const ended = vi.fn();
    document.addEventListener('mayi-session-ended', ended);
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          url.endsWith('/a/parties')
            ? new Promise<Response>((resolve) => {
                release = resolve;
              })
            : Promise.resolve(response(policy(url.endsWith('/b') ? 'b' : 'a'))),
        ),
      );
      mount('/policies/a');
      await screen.findByRole('heading', { name: 'POL-a' });
      const other = screen.getByText('Diğer işlemler');
      expect(other.closest('details')?.hasAttribute('open')).toBe(false);
      expect(other.closest('details')?.textContent).toContain('Zeyiller');
      expect(other.closest('details')?.textContent).toContain('Sigortalılar ve lehtarlar');
      fireEvent.click(other);
      fireEvent.click(screen.getByRole('link', { name: 'Sigortalılar ve lehtarlar' }));
      fireEvent.click(screen.getByRole('link', { name: 'Diğer poliçe' }));
      expect(screen.queryByRole('heading', { name: 'POL-a' })).toBeNull();
      await screen.findByRole('heading', { name: 'POL-b' });
      await act(async () =>
        release(
          response(
            [
              {
                id: 'stale',
                customerDisplayName: 'Eski Sigortalı',
                role: 'INSURED',
                status: 'ACTIVE',
              },
            ],
            status,
          ),
        ),
      );
      expect(screen.queryByText('Eski Sigortalı')).toBeNull();
      expect(ended).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('mayi-session-ended', ended);
    }
  },
);
it('shows an empty collection and rejects inverted dates without issuing another query', async () => {
  const fetcher = vi.fn(async () => response({ items: [], hasMore: false, nextCursor: null }));
  vi.stubGlobal('fetch', fetcher);
  mount();
  await screen.findByRole('heading', { name: 'Poliçe bulunamadı' });
  fireEvent.click(screen.getByText('Filtreler', { exact: true }));
  fireEvent.change(screen.getByLabelText('İlk vade'), { target: { value: '2026-12-31' } });
  fireEvent.change(screen.getByLabelText('Son vade'), { target: { value: '2026-01-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Filtreleri uygula' }));
  await screen.findByRole('alert');
  expect(fetcher.mock.calls).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Sonraki sayfa' })).toBeNull();
});
it.each([401, 403, 404])(
  'cleans protected detail content for denied status %i without raw diagnostics',
  async (status) => {
    const ended = vi.fn();
    document.addEventListener('mayi-session-ended', ended);
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => response(null, status)),
      );
      mount('/policies/a');
      await screen.findByRole('alert');
      expect(document.body.textContent).not.toContain('unsafe SQL');
      expect(screen.queryByText('Yetkili Müşteri')).toBeNull();
      expect(ended).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
    } finally {
      document.removeEventListener('mayi-session-ended', ended);
    }
  },
);
it('keeps the authorized originating customer selected even outside the legacy first customer page', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      response(
        url === '/api/customers/origin'
          ? { id: 'origin', displayName: 'Kaynak Müşteri', archivedAt: null }
          : url === '/api/catalogs/selectable'
            ? { insurers: [], branches: [], products: [], paymentMethods: [], lossReasons: [] }
            : url.startsWith('/api/customers?')
              ? { items: [{ id: 'other', displayName: 'Diğer Müşteri' }] }
              : { items: [], hasMore: false, nextCursor: null },
      ),
    ),
  );
  mount('/policies/legacy?customerId=origin');
  await screen.findByRole('option', { name: 'Diğer Müşteri' });
  expect((screen.getByLabelText('Müşteri') as unknown as HTMLSelectElement).value).toBe('origin');
});
it('does not mount legacy mutation forms when the customer handoff is denied', async () => {
  const fetcher = vi.fn(async () => response(null, 403));
  vi.stubGlobal('fetch', fetcher);
  mount('/policies/legacy?customerId=foreign');
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Müşteri')).toBeNull();
  expect(fetcher.mock.calls).toHaveLength(1);
});
it('returns from policy detail to the same customer policy page and row', async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      return response(
        url.includes('/api/policies?')
          ? { items: [policy()], hasMore: false, nextCursor: null }
          : url === '/api/policies/a'
            ? policy()
            : url.includes('/renewals')
              ? { items: [], nextCursor: null }
              : customerDetailFixture('customer', { displayName: 'Yetkili Müşteri' }),
      );
    }),
  );
  const profile = '/customers/customer?section=policies&after=example';
  mount(profile);
  const policyRow = await screen.findByRole('link', { name: /Birleşik Kasko.*POL-a/ });
  expect(policyRow.getAttribute('href')).toBe('/policies/a');
  fireEvent.click(policyRow);
  const back = await screen.findByRole('link', { name: 'Müşterinin poliçelerine dön' });
  expect(back.getAttribute('href')).toBe(profile);
  fireEvent.click(back);
  const restored = await screen.findByRole('link', { name: /Birleşik Kasko.*POL-a/ });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  const url = urls.find((url) => url.startsWith('/api/policies?'))!;
  expect(url).toContain('pageSize=20');
  expect(url).not.toContain('limit=');
});

it('returns from a newly saved policy to the latest page of the originating customer', async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/policies/a') return response(policy());
      if (url.startsWith('/api/policies?'))
        return response({ items: [policy()], hasMore: false, nextCursor: null });
      if (url.includes('/renewals')) return response({ items: [], nextCursor: null });
      return response(customerDetailFixture('customer', { displayName: 'Yetkili Müşteri' }));
    }),
  );
  mount({
    pathname: '/policies/a',
    state: {
      customerProfileUrl:
        '/customers/customer?section=policies&after=old&policiesAfter=new&renewalsAfter=keep',
      listPositionKey: 'old-page',
      policyCreated: 'a',
      policySaved: 'a',
      renewalPending: true,
    },
  });
  expect(
    await screen.findByText('Poliçe kaydedildi. Yenileme kaydı henüz doğrulanamadı.'),
  ).toBeTruthy();
  const back = await screen.findByRole('link', { name: 'Müşterinin poliçelerine dön' });
  expect(back.getAttribute('href')).toBe('/customers/customer?section=policies&renewalsAfter=keep');
  fireEvent.click(back);
  const row = await screen.findByRole('link', { name: /Birleşik Kasko.*POL-a/ });
  await waitFor(() => expect(document.activeElement).toBe(row));
  const url = urls.find((item) => item.startsWith('/api/policies?'))!;
  expect(url).toContain('sort=created_at_desc');
  expect(url).not.toContain('cursor=');
});

it('warns staff about hidden vehicle branches without allowing a catalog change', async () => {
  const fetcher = vi.fn(async (path: string) =>
    response(
      path === '/api/catalogs/branches'
        ? ['KASKO', 'TRAFIK', 'HOME'].map((code) => ({
            code,
            name: code,
            id: code,
            version: 1,
            status: 'ACTIVE',
            supportsVehicleDetails: false,
          }))
        : { items: [], nextCursor: null },
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  mount('/policies?status=VEHICLE_REVIEW', ['customer.read', 'policy.read']);
  expect(await screen.findByText(/KASKO, TRAFIK\./)).toBeTruthy();
  expect(screen.getByText(/acente sahibine başvurun/)).toBeTruthy();
  expect(screen.queryByText(/için aç$/)).toBeNull();
  expect(screen.queryByText(/HOME/)).toBeNull();
});
it('rechecks branch settings after concurrent edits without overwriting a newer version', async () => {
  let version = 1;
  let calls = 0;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/csrf-token') return response({ token: 'csrf' });
    if (path === '/api/catalogs/branches')
      return response([
        {
          code: 'KASKO',
          name: 'Kasko',
          id: 'k',
          version,
          status: 'ACTIVE',
          supportsVehicleDetails: version === 3,
        },
      ]);
    if (path === '/api/catalogs/branches/k' && init?.method === 'PATCH') {
      calls++;
      const match =
        JSON.stringify(JSON.parse(String(init.body))) ===
        JSON.stringify({ name: 'Kasko', expectedVersion: version, supportsVehicleDetails: true });
      if (!match) return response({}, 400);
      version++;
      return response({}, version === 2 ? 409 : 200);
    }
    return response({ items: [], nextCursor: null });
  });
  vi.stubGlobal('fetch', fetcher);
  mount('/policies?status=VEHICLE_REVIEW', ['policy.read', 'catalog.manage']);
  fireEvent.click(await screen.findByRole('button', { name: 'Kasko için aç' }));
  await screen.findByText(/Branş ayarını yeniden kontrol edin/);
  expect(calls).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Kasko için aç' }));
  await waitFor(() => expect(version).toBe(3));
  await waitFor(() => expect(screen.queryByText('Kasko için aç')).toBeNull());
  expect(calls).toBe(2);
  expect(fetcher.mock.calls.filter(([url]) => url.startsWith('/api/policies?'))).toHaveLength(3);
});
