import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { RenewalOfferTable } from '../src/app/pages/sales/RenewalOfferTable';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Price = {
  source: 'PRICE_REVISION';
  priceId: string;
  priceVersion: number;
  revisionId: string;
  revisionNumber: number;
  insurerId: string;
  insurerName: string;
  amountMinor: number;
  currency: string;
  createdAt: string;
  termsNote: null;
  offeredPeriod: null;
  eventState?: 'NOT_SHARED' | 'SHARED' | 'CUSTOMER_ACCEPTED' | 'ACCEPTANCE_REVOKED';
};
const names: Record<string, string> = { i1: 'Anadolu Sigorta', i2: 'Axa', i3: 'Allianz' };
function server(start: Price[] = [], failInsurer?: string) {
  let caseVersion = 4;
  const prices = [...start];
  const ops = new Map<string, unknown>();
  const events: string[] = [];
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(status < 300 ? { success: true, data } : data), { status });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/csrf-token') return reply({ token: 't' });
    if (url === '/api/catalogs/insurers')
      return reply([
        { id: 'i3', name: 'Allianz', status: 'ACTIVE' },
        { id: 'i2', name: 'Axa', status: 'ACTIVE' },
        { id: 'i1', name: 'Anadolu Sigorta', status: 'ACTIVE', code: 'ANADOLU' },
        { id: 'i9', name: 'Pasif Sigorta', status: 'INACTIVE' },
      ]);
    if (url.startsWith('/api/sales-cases/case1/prices?'))
      return reply({
        canManage: true,
        hasMore: false,
        nextCursor: null,
        items: [
          ...prices,
          {
            source: 'QUOTE_VERSION',
            insurerId: 'i1',
            insurerName: 'Anadolu Sigorta',
            amountMinor: 990000,
            currency: 'TRY',
            createdAt: '2026-10-01T09:00:00.000Z',
            quoteId: 'q1',
            quoteVersionId: 'qv1',
            quoteVersionNumber: 1,
            quoteStatus: 'SENT',
            validUntil: '2026-10-20T09:00:00.000Z',
            startDate: '2026-11-01',
            endDate: '2027-11-01',
            termsNote: null,
          },
        ],
      });
    if (method === 'POST' && /\/api\/sales-cases\/case1\/prices(\/[^/]+\/revisions)?$/.test(url)) {
      const command = JSON.parse(String(init!.body));
      const existing = prices.find((p) => url.includes('/' + p.priceId + '/'));
      const insurerId = existing?.insurerId ?? command.insurerId;
      if (insurerId === failInsurer)
        return reply(
          { success: false, error: { code: 'CONFLICT', message: 'Kayıt değişti.' } },
          409,
        );
      expect(command.expectedCaseVersion).toBe(caseVersion);
      const priceVersion = (existing?.priceVersion ?? 0) + 1;
      const row: Price = {
        source: 'PRICE_REVISION',
        priceId: existing?.priceId ?? 'p-' + insurerId,
        priceVersion,
        revisionId: `r-${insurerId}-${priceVersion}`,
        revisionNumber: priceVersion,
        insurerId,
        insurerName: names[insurerId]!,
        amountMinor: command.amountMinor,
        currency: 'TRY',
        createdAt: '2026-12-09T09:00:00.000Z',
        termsNote: null,
        offeredPeriod: null,
      };
      if (existing) prices.splice(prices.indexOf(existing), 1, row);
      else prices.push(row);
      const result = {
        operationId: crypto.randomUUID(),
        caseId: 'case1',
        caseVersion: ++caseVersion,
        priceId: row.priceId,
        priceVersion,
        revisionId: row.revisionId,
        revisionNumber: priceVersion,
      };
      ops.set(result.operationId, result);
      return reply(result);
    }
    const op = url.match(/\/(?:price|price-event)-operations\/(.+)$/);
    if (op) return reply(ops.get(op[1]!));
    const revision = url.match(/\/prices\/([^/]+)\/revisions\/([^/?]+)$/);
    if (revision) {
      const { eventState: _state, ...row } = prices.find((p) => p.revisionId === revision[2])!;
      return reply(row);
    }
    const context = url.match(/\/price-event-context\/(.+)$/);
    if (context) {
      const row = prices.find((p) => p.revisionId === context[1])!;
      const state = row.eventState ?? 'NOT_SHARED';
      return reply({
        taskId: 'task1',
        taskVersion: 2,
        caseVersion,
        revisionId: row.revisionId,
        allowedEvents:
          state === 'NOT_SHARED'
            ? ['SHARED']
            : state === 'CUSTOMER_ACCEPTED'
              ? ['ACCEPTANCE_REVOKED']
              : ['CUSTOMER_ACCEPTED'],
      });
    }
    if (method === 'POST' && url === '/api/sales-cases/case1/price-events') {
      const command = JSON.parse(String(init!.body));
      expect(command.expectedCaseVersion).toBe(caseVersion);
      events.push(command.event);
      const row = prices.find((p) => p.revisionId === command.revisionId)!;
      row.eventState =
        command.event === 'SHARED'
          ? 'SHARED'
          : command.event === 'CUSTOMER_ACCEPTED'
            ? 'CUSTOMER_ACCEPTED'
            : 'ACCEPTANCE_REVOKED';
      const result = {
        operationId: crypto.randomUUID(),
        caseId: 'case1',
        caseVersion: ++caseVersion,
        eventId: crypto.randomUUID(),
        revisionId: command.revisionId,
        event: command.event,
        occurredAt: command.occurredAt,
      };
      ops.set(result.operationId, result);
      return reply(result);
    }
    throw Error('Unexpected ' + method + ' ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  const props = {
    caseId: 'case1',
    enabled: true,
    readOnly: false,
    canOperate: () => true,
    resolveCase: async () => ({ id: 'case1', version: caseVersion }),
    onRisk: vi.fn(),
    onSaved: vi.fn(),
    onIssue: vi.fn(),
  };
  render(<RenewalOfferTable {...props} />);
  const writes = () =>
    fetcher.mock.calls.filter(([, i]) => i?.method === 'POST').map(([url]) => String(url));
  return { props, writes, events };
}
const anadoluPrice: Price = {
  source: 'PRICE_REVISION',
  priceId: 'p-i1',
  priceVersion: 1,
  revisionId: 'r-i1-1',
  revisionNumber: 1,
  insurerId: 'i1',
  insurerName: 'Anadolu Sigorta',
  amountMinor: 1200000,
  currency: 'TRY',
  createdAt: '2026-12-01T09:00:00.000Z',
  termsNote: null,
  offeredPeriod: null,
};

it('lists active companies Anadolu first and saves three amounts with one button', async () => {
  const { writes, props } = server();
  const anadolu = await screen.findByLabelText('Anadolu Sigorta');
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows.map((row) => within(row).getByRole('rowheader').textContent)).toEqual([
    'Anadolu Sigorta',
    'Allianz',
    'Axa',
    'Anadolu Sigorta',
  ]);
  expect(screen.queryByText('Pasif Sigorta')).toBeNull();
  fireEvent.change(anadolu, { target: { value: '12500' } });
  fireEvent.change(screen.getByLabelText('Allianz'), { target: { value: '13.250,50' } });
  fireEvent.change(screen.getByLabelText('Axa'), { target: { value: '11900' } });
  expect(screen.getByText('Kaydedilecek: 13.250,50 ₺')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Tutarları kaydet' }));
  await screen.findByText('3 teklif tutarı kaydedildi.');
  expect(writes()).toEqual([
    '/api/sales-cases/case1/prices',
    '/api/sales-cases/case1/prices',
    '/api/sales-cases/case1/prices',
  ]);
  await screen.findByText('Kayıtlı: 11.900,00 ₺');
  expect(props.onSaved).toHaveBeenCalledWith('case1');
});

it('marks the old-model offer as a read-only past record', async () => {
  server([anadoluPrice]);
  const past = await screen.findByText('Geçmiş kayıt · iletildi');
  const row = past.closest('tr')!;
  expect(within(row).queryByRole('button')).toBeNull();
  expect(within(row).getByText('Eski teklif modeli; yalnız görüntülenir.')).toBeTruthy();
});

it('records the customer choice in one click (sent, then chosen) and offers Poliçeleştir on that row', async () => {
  const { events, props } = server([anadoluPrice]);
  fireEvent.click(await screen.findByRole('button', { name: 'Müşteri bunu seçti' }));
  await screen.findByText(/Müşteri seçimi kaydedildi: Anadolu Sigorta/);
  expect(events).toEqual(['SHARED', 'CUSTOMER_ACCEPTED']);
  const issue = await screen.findByRole('button', { name: 'Poliçeleştir' });
  expect(screen.getByText('Müşteri seçti')).toBeTruthy();
  fireEvent.click(issue);
  expect(props.onIssue).toHaveBeenCalledWith(expect.objectContaining({ revisionId: 'r-i1-1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Seçimi geri al' }));
  await screen.findByText('Anadolu Sigorta seçimi geri alındı.');
  expect(events).toEqual(['SHARED', 'CUSTOMER_ACCEPTED', 'ACCEPTANCE_REVOKED']);
});

it('stops at the first failed company, names it, and keeps the unsaved amounts', async () => {
  const { writes } = server([], 'i3');
  fireEvent.change(await screen.findByLabelText('Anadolu Sigorta'), { target: { value: '12500' } });
  fireEvent.change(screen.getByLabelText('Allianz'), { target: { value: '13000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tutarları kaydet' }));
  await screen.findByText(
    /Allianz tutarı kaydedilmedi: Kayıt değişti\. Önceki 1 tutar kaydedildi\./,
  );
  expect(writes()).toHaveLength(2);
  expect((screen.getByLabelText('Allianz') as HTMLInputElement).value).toBe('13000');
  expect((screen.getByLabelText('Anadolu Sigorta') as HTMLInputElement).value).toBe('');
});

it('does not save while a choice needs the typed amounts saved first', async () => {
  const { writes } = server([anadoluPrice]);
  fireEvent.change(await screen.findByLabelText('Axa'), { target: { value: '9000' } });
  expect(screen.getByRole('button', { name: 'Müşteri bunu seçti' }).hasAttribute('disabled')).toBe(
    true,
  );
  expect(writes()).toEqual([]);
});
