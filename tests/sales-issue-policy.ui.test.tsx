import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { invalidateCsrfToken } from '../src/app/csrf';
import { SalesIssueSection } from '../src/app/pages/sales/SalesIssueSection';

const context = {
  caseId: 'case',
  caseVersion: 4,
  taskId: 'task',
  taskVersion: 1,
  customerId: 'customer',
  customerName: 'Sentetik Müşteri',
  branchId: 'b',
  branchName: 'Kasko',
  canCreate: true,
};
const row = { agencyId: 'a', status: 'ACTIVE', version: 1 };
const insurer = { ...row, id: 'i', name: 'Anadolu Sigorta' };
const catalogs = {
  insurers: [insurer],
  branches: [{ ...row, id: 'b', name: 'Kasko' }],
  products: [{ ...row, id: 'p', name: 'Kasko', insurerId: 'i', branchId: 'b' }],
  paymentMethods: [
    { ...row, id: 'm', name: 'Nakit', supportsInstallments: false, maxInstallments: 1 },
  ],
};
const policy = {
  ...row,
  id: 'policy',
  customerId: 'customer',
  branchId: 'b',
  insurerId: 'i',
  policyNumber: 'PL-20',
  archivedAt: null,
  startDate: '2027-01-10',
  endDate: '2027-04-01',
  grossPremiumMinor: 12345,
  currency: 'TRY',
};
const source = {
  kind: 'PRICE_REVISION',
  caseId: 'case',
  expectedCaseVersion: 4,
  revisionId: 'rev',
  acceptanceEventId: 'accept',
};
const accepted = {
  source,
  insurerId: 'i',
  insurerName: insurer.name,
  branchId: 'b',
  amountMinor: 12345,
  currency: 'TRY',
  startDate: policy.startDate,
  endDate: policy.endDate,
};
const result = {
  operationId: '00000000-0000-4000-8000-000000000004',
  caseId: 'case',
  caseVersion: 5,
  taskId: 'task',
  taskVersion: 2,
  policyId: 'policy',
  policyVersion: 1,
  createdPolicy: true,
  closedAt: '2026-11-19T13:00:00.000Z',
};
const ok = (data: unknown, status = 200) => Response.json({ success: true, data }, { status });
const failure = () => new Response(null, { status: 503 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => invalidateCsrfToken());

function setup(
  resolve?: (url: string, init?: RequestInit) => Response | undefined,
  revisionId?: string,
) {
  const changed = vi.fn();
  const risk = vi.fn();
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const override = resolve?.(url, init);
    if (override) return override;
    if (url.endsWith('issue-context')) return ok(context);
    if (url.endsWith('issue-price-options')) return ok({ options: [accepted], nextAfter: null });
    if (url.endsWith('csrf-token')) return ok({ token: 'csrf' });
    if (url.endsWith('issue-operation')) return ok(result);
    if (url.endsWith('issue-policy')) return ok(result, 201);
    if (url.includes('/api/policies?')) return ok({ items: [policy], nextCursor: null });
    if (url.endsWith('catalogs/selectable')) return ok(catalogs);
    throw Error(url);
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter>
      <SalesIssueSection
        caseId="case"
        expectedTaskId="task"
        issueRequest={revisionId ? { revisionId, taskId: 'task' } : undefined}
        canOperate={() => true}
        onRisk={risk}
        onChanged={changed}
      />
    </MemoryRouter>,
  );
  if (!revisionId) fireEvent.click(screen.getByRole('button', { name: 'Poliçelendir' }));
  return {
    changed,
    risk,
    fetcher,
    writes: () => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
  };
}

it('uses the exact accepted price and offered period from a later page without resubmitting them', async () => {
  const f = setup((url) => {
    if (url.endsWith('issue-price-options'))
      return ok({
        options: [{ ...accepted, source: { ...source, revisionId: 'different' } }],
        nextAfter: 'more',
      });
    if (url.endsWith('issue-price-options?after=more'))
      return ok({ options: [{ ...accepted, currency: 'EUR' }], nextAfter: null });
  }, 'rev');
  const number = await screen.findByLabelText('Yeni poliçe numarası *');
  expect(screen.queryByLabelText('Kayıtlı teklif *')).toBeNull();
  expect(screen.getByLabelText('Brüt prim *')).toHaveProperty('value', '123.45');
  expect(screen.getByLabelText('Para birimi *')).toHaveProperty('value', 'EUR');
  expect(screen.getByLabelText('Başlangıç tarihi *')).toHaveProperty('value', policy.startDate);
  expect(screen.getByLabelText('Bitiş tarihi *')).toHaveProperty('value', policy.endDate);
  fireEvent.change(number, { target: { value: 'PL-20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect(f.writes()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  expect(screen.getByLabelText('Yeni poliçe numarası *')).toHaveProperty('value', 'PL-20');
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  fireEvent.click(screen.getByRole('button', { name: 'Poliçeyi kaydet' }));
  await waitFor(() => expect(f.changed).toHaveBeenCalledWith(result));
  expect(f.writes()).toHaveLength(1);
  expect(JSON.parse(String(f.writes()[0]?.[1]?.body))).toMatchObject({
    source: { revisionId: 'rev' },
    result: {
      policy: {
        currency: 'EUR',
        paymentMethodId: 'm',
        startDate: policy.startDate,
        endDate: policy.endDate,
      },
    },
  });
});
it('requires a deliberate choice if the requested acceptance is no longer available', async () => {
  const f = setup(undefined, 'revoked');
  await screen.findByText(/Seçtiğiniz teklif artık kullanılamıyor/);
  expect(screen.getByLabelText('Kayıtlı teklif *')).toHaveProperty('value', '');
  expect(screen.queryByLabelText('Yeni poliçe numarası *')).toBeNull();
  expect(f.writes()).toHaveLength(0);
});
it('keeps the shortcut out of creation when the server does not permit it', async () => {
  const f = setup(
    (url) => (url.endsWith('issue-context') ? ok({ ...context, canCreate: false }) : undefined),
    'rev',
  );
  await screen.findByRole('button', { name: 'Mevcut poliçeyi bağla' });
  expect(screen.queryByLabelText('Yeni poliçe numarası *')).toBeNull();
  expect(f.fetcher.mock.calls.some(([url]) => url.endsWith('issue-price-options'))).toBe(false);
  expect(f.writes()).toHaveLength(0);
});
it('requires a reason if a prefilled price is changed', async () => {
  const f = setup(undefined, 'rev');
  fireEvent.change(await screen.findByLabelText('Yeni poliçe numarası *'), {
    target: { value: 'NEW-10' },
  });
  fireEvent.change(screen.getByLabelText('Brüt prim *'), { target: { value: '150' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByText('Teklif ile poliçe arasındaki farkın nedenini seçin.');
  expect(f.writes()).toHaveLength(0);
});
it.each([false, true])(
  'creates from an accepted price with product choice needed: %s',
  async (multiple) => {
    const f = setup((url) => {
      if (multiple && url.endsWith('catalogs/selectable'))
        return ok({
          ...catalogs,
          products: [
            ...catalogs.products,
            { ...catalogs.products[0], id: 'p2', name: 'Kasko Plus' },
          ],
        });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Yeni poliçe kaydet' }));
    await screen.findByRole('option', { name: /Anadolu Sigorta ·/ });
    fireEvent.change(screen.getByLabelText('Kayıtlı teklif *'), { target: { value: 'price:rev' } });
    fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
    for (const [label, value] of [
      ['Ödeme yöntemi *', 'm'],
      ['Yeni poliçe numarası *', 'PL-20'],
    ])
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    if (multiple) {
      const product = screen.getByLabelText('Ürün *');
      expect(product).toHaveProperty('value', '');
      fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
      expect(screen.getByText(/bağlı aktif ürünü seçin/)).toBeTruthy();
      expect(f.writes()).toHaveLength(0);
      fireEvent.change(product, { target: { value: 'p2' } });
    } else {
      expect(screen.queryByLabelText('Ürün *')).toBeNull();
      expect(screen.getByText('Ürün otomatik seçildi.')).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
    expect(screen.getByText('Müşterinin kabul ettiği fiyat')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Poliçeyi kaydet' }));
    await waitFor(() => expect(f.changed).toHaveBeenCalledWith(result));
    expect(f.writes()).toHaveLength(1);
    expect(JSON.parse(String(f.writes()[0]?.[1]?.body))).toMatchObject({
      expectedCaseVersion: 4,
      expectedTaskId: 'task',
      expectedTaskVersion: 1,
      source: { kind: 'PRICE_REVISION', revisionId: 'rev', acceptanceEventId: 'accept' },
      result: {
        kind: 'CREATE_POLICY',
        policy: {
          insurerId: 'i',
          branchId: 'b',
          productId: multiple ? 'p2' : 'p',
          grossPremium: '123.45',
          endDate: '2027-04-01',
        },
      },
    });
  },
);

it('explains a missing insurer and branch product before opening policy details', async () => {
  const catalogWithoutMatch = {
    ...catalogs,
    products: [{ ...catalogs.products[0], insurerId: 'another-company' }],
  };
  const f = setup((url) => {
    if (url.endsWith('catalogs/selectable')) return ok(catalogWithoutMatch);
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Yeni poliçe kaydet' }));
  await screen.findByRole('option', { name: /Anadolu Sigorta ·/ });
  fireEvent.change(screen.getByLabelText('Kayıtlı teklif *'), { target: { value: 'price:rev' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect(screen.getByText(/Bu sigorta şirketinin bu branşta aktif ürünü yok/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Poliçe seçeneklerini yenile' })).toBeTruthy();
  expect(screen.queryByLabelText('Ürün *')).toBeNull();
  expect(f.writes()).toHaveLength(0);
});

it('links with an explicit no-quote reason, retries ambiguous POST exactly, and then uses only GET verification', async () => {
  let posts = 0,
    reads = 0;
  const f = setup((url) => {
    if (url.endsWith('/issue-policy')) return ++posts === 1 ? failure() : ok(null);
    if (url.endsWith('/issue-operation'))
      return ++reads === 1 ? failure() : ok({ ...result, createdPolicy: false });
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Mevcut poliçeyi bağla' }));
  await screen.findByRole('option', { name: /PL-20/ });
  fireEvent.change(screen.getByLabelText('Mevcut poliçe *'), { target: { value: 'policy' } });
  fireEvent.change(screen.getByLabelText('Kayıtlı teklif *'), { target: { value: 'NONE' } });
  fireEvent.change(screen.getByLabelText('Teklif kaydı olmadan devam etme nedeni *'), {
    target: { value: 'Müşteri doğrudan onayladı' },
  });
  fireEvent.click(screen.getByLabelText('Poliçeyi kontrol ettim, takibi kapat'));
  fireEvent.click(screen.getByRole('button', { name: 'Poliçeyi bağla' }));
  await screen.findByText(/Kayıt sonucu belirsiz/);
  fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
  await screen.findByText(/Sonuç henüz doğrulanamadı/);
  fireEvent.click(screen.getByRole('button', { name: 'Kaydı kontrol et' }));
  await waitFor(() => expect(f.changed).toHaveBeenCalledWith({ ...result, createdPolicy: false }));
  expect(f.writes()).toHaveLength(2);
  expect(f.writes()[0]).toEqual(f.writes()[1]);
  expect(JSON.parse(String(f.writes()[0]?.[1]?.body))).toMatchObject({
    source: { kind: 'NO_QUOTE', reason: 'Müşteri doğrudan onayladı' },
    result: { kind: 'LINK_POLICY', policyId: 'policy', expectedPolicyVersion: 1 },
  });
});

it('keeps another task out of the workflow', async () => {
  const f = setup((url) =>
    url.endsWith('/issue-context') ? ok({ ...context, taskId: 'other' }) : undefined,
  );
  await screen.findByText(/Bu takip az önce değişti/);
  expect(screen.queryByRole('button', { name: 'Yeni poliçe kaydet' })).toBeNull();
  expect(f.writes()).toHaveLength(0);
});
