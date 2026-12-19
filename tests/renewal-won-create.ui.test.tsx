import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WonPolicyOperation } from '../src/app/pages/today-work/WonPolicyOperation';
import { invalidateCsrfToken } from '../src/app/csrf';
import { StrictMode } from 'react';
import type { TodayTaskDto } from '../src/shared/types';
const task = {
  taskId: 't',
  renewalId: 'r',
  customerId: 'c',
  customerDisplayName: 'Sentetik',
  policyId: 'old',
  policyNumber: 'OLD',
  policyEndDate: '2026-12-31',
  taskVersion: 7,
  renewalVersion: 3,
  assigneeMembershipId: 'self',
  renewalState: 'CONTACT_PENDING',
} as TodayTaskDto;
const row = { agencyId: 'a', status: 'ACTIVE', version: 1 };
const catalogs = {
  insurers: [{ ...row, id: 'i', name: 'Sigortacı' }],
  branches: [{ ...row, id: 'b', name: 'Branş', dataClassification: 'GENERAL' }],
  products: [{ ...row, id: 'p', name: 'Ürün', insurerId: 'i', branchId: 'b' }],
  paymentMethods: [
    { ...row, id: 'm', name: 'Peşin', supportsInstallments: false, maxInstallments: 12 },
  ],
  lossReasons: [],
};
const policy = {
  id: 'created',
  agencyId: 'a',
  customerId: 'c',
  customer: { id: 'c' },
  insurerId: 'i',
  productId: 'p',
  branchId: 'b',
  paymentMethodId: 'm',
  assigneeMembershipId: 'self',
  policyNumber: 'NEW-1',
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  grossPremiumMinor: 125050,
  currency: 'TRY',
  installmentCount: null,
  status: 'ACTIVE',
  archivedAt: null,
  version: 1,
  insurer: { id: 'i', name: 'Sigortacı' },
  product: { id: 'p', name: 'Ürün' },
};
const result = {
  renewalId: 'r',
  primaryTaskId: 't',
  previousState: 'CONTACT_PENDING',
  state: 'WON',
  renewalVersion: 4,
  taskVersion: 8,
  closedAt: '2026-10-19T09:00:00.000Z',
  createdPolicyId: 'created',
  acceptedQuoteVersionId: null,
  acceptedPolicyId: null,
  newPolicyIds: ['created'],
  linkIds: ['link'],
  links: [
    {
      id: 'link',
      newPolicyId: 'created',
      allocatedNewPremiumMinor: 125050,
      currency: 'TRY',
      differentPolicyholderReasonCode: null,
    },
  ],
};
const response = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify(
      status < 400
        ? { success: true, data }
        : { success: false, error: { code: 'CONFLICT', message: 'unsafe diagnostic' } },
    ),
    { status },
  );
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => invalidateCsrfToken());
function fixture(
  override?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined,
  strict = false,
  startWith?: { revisionId: string; n: number },
  autoStart = false,
) {
  const risk = vi.fn();
  const applied = vi.fn(),
    read = vi.fn(async () => ({ current: { ...task }, apply: vi.fn() }));
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const r = override?.(url, init);
    if (r) return r;
    if (url.endsWith('csrf-token')) return response({ token: 'csrf' });
    if (url === '/api/catalogs/selectable') return response(catalogs);
    if (url.endsWith('/won-price-options')) return response({ options: [], nextAfter: null });
    if (url === '/api/policies/created') return response(policy);
    if (url === '/api/policies/old')
      return response({ ...policy, id: 'old', policyNumber: 'OLD', endDate: task.policyEndDate });
    if (url.startsWith('/api/customers/c/renewals'))
      return response({ items: [{ id: 'r', state: 'WON', version: 4 }], nextCursor: null });
    if (init?.method === 'POST') return response(result, 201);
    throw Error(url);
  });
  vi.stubGlobal('fetch', fetcher);
  const ui = (
    <WonPolicyOperation
      mode="CREATE_POLICY"
      task={task}
      startWith={startWith}
      autoStart={autoStart}
      returnToList={autoStart ? vi.fn() : undefined}
      read={read}
      canOperate={() => true}
      blocked={() => false}
      onRisk={risk}
      onApplied={applied}
    />
  );
  const view = render(strict ? <StrictMode>{ui}</StrictMode> : ui);
  return { fetcher, applied, read, view, risk };
}
it('direct renewal skips offers, keeps the same number for the same insurer and resets on change', async () => {
  const f = fixture(
    (url) =>
      url === '/api/catalogs/selectable'
        ? response({
            ...catalogs,
            insurers: [...catalogs.insurers, { ...row, id: 'other', name: 'Diğer' }],
            products: [
              ...catalogs.products,
              { ...row, id: 'p2', name: 'Diğer ürün', insurerId: 'other', branchId: 'b' },
            ],
          })
        : undefined,
    true,
    undefined,
    true,
  );
  const number = (await screen.findByLabelText('Poliçe numarası *')) as HTMLInputElement;
  expect(number.value).toBe('OLD');
  await waitFor(() => expect(f.risk).toHaveBeenLastCalledWith({ dirty: false, unresolved: false }));
  expect(screen.queryByLabelText('Kayıtlı teklif *')).toBeNull();
  expect(
    f.fetcher.mock.calls.some(([u]) => u.includes('/quotes') || u.includes('won-price-options')),
  ).toBe(false);
  const insurer = screen.getByLabelText('Sigorta şirketi *');
  fireEvent.change(insurer, { target: { value: 'other' } });
  expect(number.value).toBe('');
  await waitFor(() => expect(f.risk).toHaveBeenLastCalledWith({ dirty: true, unresolved: false }));
  fireEvent.change(insurer, { target: { value: 'i' } });
  expect(number.value).toBe('OLD');
  fireEvent.change(number, { target: { value: 'EDITED' } });
  fireEvent.change(screen.getByLabelText(/^Brüt prim/), { target: { value: '1200' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByText('EDITED');
  fireEvent.click(screen.getByRole('button', { name: 'Yenilemelere dön' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Forma dön' }));
  expect(screen.getByText('EDITED')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  expect((screen.getByLabelText('Poliçe numarası *') as HTMLInputElement).value).toBe('EDITED');
});
async function fill(premium = '1250.50') {
  fireEvent.click(screen.getByRole('button', { name: 'Poliçelendir' }));
  fireEvent.change(await screen.findByLabelText('Kayıtlı teklif *'), { target: { value: 'NONE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByRole('option', { name: 'Sigortacı' });
  for (const [label, value] of [
    ['Sigorta şirketi', 'i'],
    ['Branş', 'b'],
    ['Ödeme yöntemi', 'm'],
    ['Yeni poliçe numarası', 'NEW-1'],
    ['Başlangıç tarihi', '2027-01-01'],
    ['Bitiş tarihi', '2027-12-31'],
    ['Brüt prim', premium],
  ] as const)
    fireEvent.change(screen.getByLabelText(new RegExp('^' + label)), { target: { value } });
  expect(screen.queryByLabelText(/^Ürün/)).toBeNull();
  expect(screen.getByText('Otomatik seçilen ürün: Ürün')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByText(/Poliçeyi kontrol edin/);
}
function submit() {
  // The review step is the confirmation; no extra checkbox.
  fireEvent.click(screen.getByRole('button', { name: 'Poliçeyi kaydet' }));
}
const writes = (f: ReturnType<typeof fixture>) =>
  f.fetcher.mock.calls.filter(([, i]) => i?.method === 'POST');
it('uses an accepted price, protects a stale draft and verifies the updated price evidence', async () => {
  const first = {
    kind: 'PRICE_REVISION',
    caseId: 'case',
    expectedCaseVersion: 3,
    revisionId: 'v1',
    acceptanceEventId: 'ev1',
  };
  const updated = { ...first, expectedCaseVersion: 5, revisionId: 'v2', acceptanceEventId: 'ev2' };
  let stale = false;
  const f = fixture((url, init) => {
    if (url.endsWith('/won-price-options'))
      return response({
        options: [
          {
            source: stale ? updated : first,
            insurerId: 'i',
            insurerName: 'Sigortacı',
            branchId: 'b',
            amountMinor: 125050,
            currency: 'TRY',
            startDate: policy.startDate,
            endDate: policy.endDate,
          },
        ],
        nextAfter: null,
      });
    if (init?.method !== 'POST') return;
    if (stale)
      return response(
        { ...result, acceptedPriceEvidence: { ...updated, policyId: 'created' } },
        201,
      );
    stale = true;
    return Response.json(
      { success: false, error: { code: 'PRICE_ACCEPTANCE_INVALID' } },
      { status: 409 },
    );
  });
  fireEvent.click(screen.getByRole('button', { name: 'Poliçelendir' }));
  await screen.findByRole('option', { name: /Sigortacı ·/ });
  const choose = (revision: string) => {
    fireEvent.change(screen.getByLabelText('Kayıtlı teklif *'), {
      target: { value: 'price:' + revision },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  };
  choose('v1');
  expect(screen.getByLabelText(/^Sigorta şirketi/).hasAttribute('disabled')).toBe(true);
  expect((screen.getByLabelText(/^Brüt prim/) as HTMLInputElement).value).toBe('1250.50');
  expect(screen.queryByLabelText(/^Ürün/)).toBeNull();
  expect(screen.getByText('Otomatik seçilen ürün: Ürün')).toBeTruthy();
  for (const [label, value] of [
    ['Ödeme yöntemi', 'm'],
    ['Yeni poliçe numarası', 'NEW-1'],
  ])
    fireEvent.change(screen.getByLabelText(new RegExp('^' + label)), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  submit();
  await screen.findByText(/müşteri kabulü geri alınmış/);
  await waitFor(() =>
    expect(screen.getByRole('option', { name: /Sigortacı ·/ }).getAttribute('value')).toBe(
      'price:v2',
    ),
  );
  choose('v2');
  expect((screen.getByLabelText(/^Yeni poliçe numarası/) as HTMLInputElement).value).toBe('NEW-1');
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  submit();
  await waitFor(() => expect(f.applied).toHaveBeenCalledTimes(1));
  expect(writes(f).map(([, init]) => JSON.parse(init!.body as string).acceptedPriceSource)).toEqual(
    [first, updated],
  );
});
it.each(['12500,50', '12500.50', '12.500,50'])(
  'normalizes WON CREATE money only into its reviewed frozen snapshot: %s',
  async (value) => {
    const f = fixture((url, init) =>
      url === '/api/policies/created'
        ? response({ ...policy, grossPremiumMinor: 1250050 })
        : init?.method === 'POST'
          ? response(
              {
                ...result,
                links: result.links.map((link) => ({ ...link, allocatedNewPremiumMinor: 1250050 })),
              },
              201,
            )
          : undefined,
    );
    await fill(value);
    submit();
    await waitFor(() => expect(f.applied).toHaveBeenCalled());
    expect(JSON.parse(writes(f)[0]![1]!.body as string).result.policy.grossPremium).toBe(
      '12500.50',
    );
  },
);
it('creates policy and WON only through one frozen atomic command with decimal string premium', async () => {
  const f = fixture();
  await fill();
  expect(writes(f)).toHaveLength(0);
  submit();
  await waitFor(() => expect(f.applied).toHaveBeenCalled());
  expect(writes(f)[0]![0]).toBe('/api/renewals/r/close-won');
  expect(JSON.parse(writes(f)[0]![1]!.body as string)).toEqual({
    expectedPrimaryTaskId: 't',
    expectedRenewalVersion: 3,
    expectedTaskVersion: 7,
    result: {
      kind: 'CREATE_POLICY',
      policy: {
        customerId: 'c',
        insurerId: 'i',
        branchId: 'b',
        productId: 'p',
        paymentMethodId: 'm',
        assigneeMembershipId: 'self',
        policyNumber: 'NEW-1',
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        grossPremium: '1250.50',
        currency: 'TRY',
        installmentCount: null,
        status: 'ACTIVE',
      },
    },
  });
});
it.each([408, 429, 500, 503])(
  'preserves exact CREATE_POLICY retry after uncertain HTTP%s',
  async (status) => {
    let calls = 0;
    const f = fixture((_u, i) =>
      i?.method === 'POST' && ++calls === 1 ? response({}, status) : undefined,
    );
    await fill();
    submit();
    await screen.findByText(/Poliçe kaydının ulaşıp ulaşmadığı belli değil/);
    expect(
      screen.getByRole('button', { name: 'Poliçelendirmeden vazgeç' }).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Aynı poliçe oluşturma isteğini yeniden dene' }),
    );
    await waitFor(() => expect(f.applied).toHaveBeenCalled());
    expect(writes(f)).toHaveLength(2);
    expect(writes(f)[0]![0]).toBe(writes(f)[1]![0]);
    expect(writes(f)[0]![1]!.body).toBe(writes(f)[1]![1]!.body);
    expect(writes(f)[0]![1]!.headers).toEqual(writes(f)[1]![1]!.headers);
  },
);
it('keeps confirmed creation GET-only when policy readback is temporarily unavailable', async () => {
  let failed = true;
  const f = fixture((u) =>
    u === '/api/policies/created' && failed ? response({}, 503) : undefined,
  );
  await fill();
  submit();
  await screen.findByText(/Başarı henüz doğrulanmadı/);
  failed = false;
  fireEvent.click(
    screen.getByRole('button', { name: 'Yalnız oluşturulan poliçe okumalarını yeniden dene' }),
  );
  await waitFor(() => expect(f.applied).toHaveBeenCalled());
  expect(writes(f)).toHaveLength(1);
});
it.each([
  'customerId',
  'insurerId',
  'assigneeMembershipId',
  'grossPremiumMinor',
  'version',
  'status',
])('does not claim success for contradictory new policy detail %s', async (field) => {
  const f = fixture((u) =>
    u === '/api/policies/created'
      ? response({
          ...policy,
          [field]: field === 'grossPremiumMinor' ? 1 : field === 'version' ? 2 : 'wrong',
        })
      : undefined,
  );
  await fill();
  submit();
  await screen.findByText(/Başarı henüz doğrulanmadı/);
  expect(f.applied).not.toHaveBeenCalled();
  expect(writes(f)).toHaveLength(1);
});
it.each(['createdPolicyId', 'primaryTaskId', 'allocatedNewPremiumMinor'])(
  'does not trust malformed CREATE response %s despite HTTP201',
  async (field) => {
    const r =
      field === 'allocatedNewPremiumMinor'
        ? { ...result, links: [{ ...result.links[0], allocatedNewPremiumMinor: 1 }] }
        : { ...result, [field]: field === 'createdPolicyId' ? null : 'other' };
    const f = fixture((_u, i) => (i?.method === 'POST' ? response(r, 201) : undefined));
    await fill();
    submit();
    await screen.findByText(/Başarı henüz doğrulanmadı/);
    expect(f.applied).not.toHaveBeenCalled();
    expect(writes(f)).toHaveLength(1);
  },
);
it('preserves draft and requires new review after catalog lifecycle changes before POST', async () => {
  let reads = 0;
  const f = fixture((u) =>
    u === '/api/catalogs/selectable' && ++reads > 1
      ? response({ ...catalogs, products: [{ ...catalogs.products[0], status: 'INACTIVE' }] })
      : undefined,
  );
  await fill();
  submit();
  await screen.findByText(/Seçimler değişti/);
  expect(screen.getByText('Bu sigorta şirketinin bu branşta aktif ürünü yok.')).toBeTruthy();
  expect(screen.queryByLabelText(/^Ürün/)).toBeNull();
  expect(writes(f)).toHaveLength(0);
  expect(
    (screen.getByLabelText('Yeni poliçe numarası *') as unknown as HTMLInputElement).value,
  ).toBe('NEW-1');
});
it.each([
  ['Brüt prim', '1.005'],
  ['Brüt prim', '9007199254740992'],
  ['Bitiş tarihi', '2020-01-01'],
  ['Para birimi', 'ZZZ'],
])('blocks invalid %s = %s before review or POST', async (label, value) => {
  const f = fixture();
  await fill();
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  fireEvent.change(screen.getByLabelText(new RegExp('^' + label)), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect(screen.queryByText(/Poliçeyi kontrol edin/)).toBeNull();
  expect(writes(f)).toHaveLength(0);
});
it('keeps duplicate409 definitive, preserves number, compares original target, and requires explicit re-review', async () => {
  const f = fixture((u, i) =>
    i?.method === 'POST'
      ? response({}, 409)
      : u.startsWith('/api/policies?')
        ? response({ items: [], nextCursor: null, hasMore: false })
        : undefined,
  );
  await fill();
  submit();
  await screen.findByText(/Poliçe numarası önceden kaydedilmiş/);
  expect(
    screen.queryByRole('button', { name: 'Aynı poliçe oluşturma isteğini yeniden dene' }),
  ).toBeNull();
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: 'Takibi ve poliçe numarasını kontrol et' })
        .hasAttribute('disabled'),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Takibi ve poliçe numarasını kontrol et' }));
  await screen.findByRole('button', { name: 'Poliçe bilgilerini yeniden kontrol et' });
  fireEvent.click(screen.getByRole('button', { name: 'Poliçe bilgilerini yeniden kontrol et' }));
  expect(
    (screen.getByLabelText('Yeni poliçe numarası *') as unknown as HTMLInputElement).value,
  ).toBe('NEW-1');
  expect(screen.queryByRole('button', { name: 'Poliçeyi kaydet' })).toBeNull();
  expect(writes(f)).toHaveLength(1);
});
it('never adopts replacement Task B after CREATE409', async () => {
  const f = fixture((u, i) =>
    i?.method === 'POST'
      ? response({}, 409)
      : u.startsWith('/api/policies?')
        ? response({ items: [], nextCursor: null, hasMore: false })
        : undefined,
  );
  f.read.mockResolvedValue({ current: { ...task, taskId: 'B' }, apply: vi.fn() });
  await fill();
  submit();
  await screen.findByText(/Poliçe numarası önceden kaydedilmiş/);
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: 'Takibi ve poliçe numarasını kontrol et' })
        .hasAttribute('disabled'),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Takibi ve poliçe numarasını kontrol et' }));
  await screen.findByText(/Bu takip artık poliçelendirilemiyor/);
  expect(writes(f)).toHaveLength(1);
});
it('blocks catalog read failure while keeping decimal and policy-number drafts intact', async () => {
  let failed = false;
  const f = fixture((u) =>
    u === '/api/catalogs/selectable' && failed ? response({}, 503) : undefined,
  );
  await fill();
  failed = true;
  submit();
  await screen.findByText(/Taslağınız korundu/);
  expect((screen.getByLabelText('Brüt prim *') as unknown as HTMLInputElement).value).toBe(
    '1250.50',
  );
  expect(
    (screen.getByLabelText('Yeni poliçe numarası *') as unknown as HTMLInputElement).value,
  ).toBe('NEW-1');
  expect(writes(f)).toHaveLength(0);
});
it('permits explicit integer installments only for a supporting payment method', async () => {
  const cats = {
    ...catalogs,
    paymentMethods: [
      ...catalogs.paymentMethods,
      { ...row, id: 'install', name: 'Taksitli', supportsInstallments: true, maxInstallments: 4 },
    ],
  };
  const f = fixture((u) => (u === '/api/catalogs/selectable' ? response(cats) : undefined));
  await fill();
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  fireEvent.change(screen.getByLabelText('Ödeme yöntemi *'), { target: { value: 'install' } });
  expect((screen.getByLabelText('Taksit sayısı *') as unknown as HTMLSelectElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect(screen.queryByText(/Poliçeyi kontrol edin/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Taksit sayısı *'), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect(screen.queryByText(/Poliçeyi kontrol edin/)).toBeNull();
  expect(writes(f)).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Taksit sayısı *'), { target: { value: '4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByText(/Poliçeyi kontrol edin/);
  expect(writes(f)).toHaveLength(0);
});
it('suppresses an old catalog401 after component unmount', async () => {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  const ended = vi.fn();
  document.addEventListener('mayi-session-ended', ended);
  try {
    const f = fixture((u) => (u === '/api/catalogs/selectable' ? promise : undefined));
    fireEvent.click(screen.getByRole('button', { name: 'Poliçelendir' }));
    f.view.unmount();
    resolve(response({}, 401));
    await promise;
    await new Promise((r) => setTimeout(r, 0));
    expect(ended).not.toHaveBeenCalled();
    expect(writes(f)).toHaveLength(0);
  } finally {
    document.removeEventListener('mayi-session-ended', ended);
  }
});
it('loads catalogs and completes CREATE under the application StrictMode effect lifecycle', async () => {
  const f = fixture(undefined, true);
  await fill();
  submit();
  await waitFor(() => expect(f.applied).toHaveBeenCalled());
  expect(writes(f)).toHaveLength(1);
});
const selectedVersion = {
  id: 'selected-v',
  version_number: 1,
  insurer_id: 'i',
  product_id: 'p',
  branch_id: 'b',
  payment_method_id: 'm',
  start_date: '2027-01-01',
  end_date: '2027-12-31',
  valid_until: new Date(Date.now() + 86400000).toISOString(),
  gross_premium_minor: 125050,
  currency: 'TRY',
  installment_count: null,
  terms_summary: null,
};
function selectedQuote(accepted = false) {
  return {
    id: 'selected-q',
    status: accepted ? 'ACCEPTED' : 'SENT',
    version: 2,
    current_version_id: 'selected-v',
    accepted_version_id: accepted ? 'selected-v' : null,
    accepted_policy_id: accepted ? 'created' : null,
    versions: [selectedVersion],
    events: [
      { id: 'sent', quote_version_id: 'selected-v', event: 'SENT', occurred_at: result.closedAt },
      ...(accepted
        ? [
            {
              id: 'accept',
              quote_version_id: 'selected-v',
              event: 'ACCEPTED',
              occurred_at: result.closedAt,
              accepted_policy_id: 'created',
            },
          ]
        : []),
    ],
  };
}
async function chooseQuote() {
  fireEvent.click(screen.getByRole('button', { name: 'Poliçelendir' }));
  await screen.findByRole('option', { name: /Sigortacı.*1.250,50/ });
  expect((screen.getByLabelText('Kayıtlı teklif *') as unknown as HTMLSelectElement).value).toBe(
    '',
  );
  fireEvent.change(screen.getByLabelText('Kayıtlı teklif *'), { target: { value: 'selected-v' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  fireEvent.change(screen.getByLabelText('Yeni poliçe numarası *'), { target: { value: 'NEW-1' } });
}
it('D3 prefills only an explicitly chosen quote and validates its accepted new policy readback', async () => {
  let posted = false;
  const f = fixture((url, init) => {
    if (init?.method === 'POST') {
      posted = true;
      return response(
        { ...result, acceptedQuoteVersionId: 'selected-v', acceptedPolicyId: 'created' },
        201,
      );
    }
    if (/\/quotes(?:\?.*)?$/.test(url)) return response({ quotes: [selectedQuote(posted)] });
  });
  await chooseQuote();
  expect((screen.getByLabelText('Brüt prim *') as unknown as HTMLInputElement).value).toBe(
    '1250.50',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  submit();
  await waitFor(() => expect(f.applied).toHaveBeenCalledOnce());
  expect(writes(f)).toHaveLength(1);
  expect(JSON.parse(String(writes(f)[0]![1]!.body))).toMatchObject({
    acceptedQuoteVersionId: 'selected-v',
    expectedPrimaryTaskId: 't',
    result: { kind: 'CREATE_POLICY' },
  });
});
it('D3 preserves edited policy fields when going backwards and requires a human period difference choice', async () => {
  const f = fixture((url) =>
    /\/quotes(?:\?.*)?$/.test(url) ? response({ quotes: [selectedQuote()] }) : undefined,
  );
  await chooseQuote();
  fireEvent.input(screen.getByLabelText('Bitiş tarihi *'), { target: { value: '2027-03-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  await screen.findByText('Teklif ile poliçe arasındaki farkın nedenini seçin.');
  fireEvent.change(screen.getByLabelText('Farkın nedeni *'), {
    target: { value: 'PERIOD_CHANGED' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
  expect((screen.getByLabelText('Bitiş tarihi *') as unknown as HTMLInputElement).value).toBe(
    '2027-03-01',
  );
  expect(writes(f)).toHaveLength(0);
});

it('opens straight on the policy step for the price chosen on the offer table, dated from the old expiry', async () => {
  const chosen = {
    source: {
      kind: 'PRICE_REVISION',
      caseId: 'case1',
      expectedCaseVersion: 6,
      revisionId: 'rev-chosen',
      acceptanceEventId: 'event1',
    },
    insurerId: 'i',
    insurerName: 'Sigortacı',
    branchId: 'b',
    amountMinor: 1490000,
    currency: 'TRY',
    startDate: null,
    endDate: null,
  };
  fixture(
    (url) =>
      url.endsWith('/won-price-options')
        ? response({ options: [chosen], nextAfter: null })
        : undefined,
    false,
    { revisionId: 'rev-chosen', n: 1 },
  );
  await screen.findByText('Düzenlenen poliçenin bilgileri');
  expect((screen.getByLabelText('Brüt prim *') as HTMLInputElement).value).toBe('14900.00');
  expect((screen.getByLabelText('Başlangıç tarihi *') as HTMLInputElement).value).toBe(
    task.policyEndDate,
  );
  expect((screen.getByLabelText('Ödeme yöntemi *') as unknown as HTMLSelectElement).value).toBe(
    'm',
  );
  expect(screen.queryByRole('button', { name: 'Poliçelendir' })).toBeNull();
});
