// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import RenewalAnalysisPage from '../src/app/pages/renewals/RenewalAnalysisPage';
import { formatPhone } from '../src/shared/phone';

const reply = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), { status: 200 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const counts = (total: number, won: number, lost: number, open: number) => ({
  total,
  won,
  lost,
  open,
  overdue: 0,
  voided: 0,
  unverified: 0,
});
const summary = {
  counts: counts(10, 5, 3, 2),
  branches: [
    { id: 'b1', name: 'Kasko', counts: counts(6, 3, 2, 1) },
    { id: 'b2', name: 'Konut', counts: counts(4, 2, 1, 1) },
  ],
  previous: {
    from: '2025-12-01',
    to: '2025-12-31',
    branches: [
      { id: 'b1', name: 'Kasko', counts: counts(4, 3, 1, 0) },
      { id: 'b3', name: 'DASK', counts: counts(2, 2, 0, 0) },
    ],
  },
  recoveredCustomers: 1,
  unrecoveredCustomers: 2,
  insurers: [{ id: 'i1', name: 'Örnek Sigorta', counts: counts(10, 5, 3, 2) }],
  branchOptions: [],
  insurerOptions: [],
  reasons: [
    { id: 'r1', name: 'Diğer', count: 1, amounts: [{ currency: 'TRY', minor: '10000' }] },
    { id: 'r2', name: 'Fiyat', count: 2, amounts: [{ currency: 'TRY', minor: '50000' }] },
  ],
  premiums: {
    newPremium: [{ currency: 'TRY', minor: '900000' }],
    preservedPremium: [{ currency: 'TRY', minor: '750000' }],
    lostPremium: [{ currency: 'TRY', minor: '250000' }],
  },
  timestamp: '2026-12-10T09:00:00.000Z',
};
function mount(search: string, sample = summary) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(sample)),
  );
  return render(
    <MemoryRouter initialEntries={['/renewals/analysis' + search]}>
      <Routes>
        <Route path="/renewals/analysis" element={<RenewalAnalysisPage owner />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('renewal analysis charts', () => {
  it('leads with a proportional result ring and accessible links to every outcome', async () => {
    mount('?period=due&from=2026-12-01&to=2026-12-31');
    const overview = await screen.findByRole('region', { name: 'Yenileme oranı' });
    expect(overview.querySelector('.analysis-hero-value')?.textContent).toBe('%50');
    expect(within(overview).getByText('10 yenilemeden 5 tanesi yenilendi')).toBeTruthy();
    const lost = within(overview).getByRole('link', { name: /^Yenilenmeyen, 3 kayıt, %30$/ });
    expect(lost.getAttribute('href')).toContain('metric=lost');
    expect(within(overview).getByRole('link', { name: /^Açık, 2 kayıt/ })).toBeTruthy();
    const segments = overview.querySelectorAll('.analysis-donut [data-outcome]');
    expect(
      [...segments].map((s) => [
        s.getAttribute('data-outcome'),
        s.getAttribute('stroke-dasharray'),
        s.getAttribute('stroke-dashoffset'),
      ]),
    ).toEqual([
      ['won', '50 100', '0'],
      ['open', '20 100', '-50'],
      ['lost', '30 100', '-70'],
    ]);
    expect(overview.querySelector('.analysis-donut svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows each branch as a bar with its rate against last year, and drills into records', async () => {
    mount('?period=due&from=2026-12-01&to=2026-12-31');
    const branches = await screen.findByRole('region', { name: 'Branşlara göre' });
    const rows = within(branches)
      .getAllByRole('listitem')
      .filter((li) => li.matches('.analysis-group-row'));
    expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual([
      'Kasko',
      'Konut',
      'DASK',
    ]);
    const kasko = within(rows[0] as HTMLElement);
    expect(
      kasko.getByRole('link', { name: 'Kasko, Yenilenmeyen, 2 kayıt' }).getAttribute('href'),
    ).toContain('branch=b1');
    expect(kasko.getByRole('link', { name: /Kasko, bu dönem %50/ })).toBeTruthy();
    expect(kasko.getByRole('link', { name: /Kasko, geçen yıl %75/ })).toBeTruthy();
    expect(kasko.getByRole('link', { name: /Kasko, -25 yüzde puan fark/ }).textContent).toContain(
      '▼',
    );
    expect(within(rows[2] as HTMLElement).getByText('Bu dönemde kayıt yok.')).toBeTruthy();
    const widths = rows[0]!.querySelectorAll<HTMLElement>('.analysis-rate-track span');
    expect([...widths].map((el) => el.style.inlineSize)).toEqual(['50%', '75%']);
    expect(rows[2]!.querySelectorAll('.analysis-rate-track')).toHaveLength(1);
  });

  it('keeps the company, branch and period while moving to another month, leaving the previous list behind', async () => {
    mount(
      '?period=closed&from=2026-01-01&to=2026-01-31&branch=b1&insurer=i1&metric=won&cursor=history',
    );
    const link = screen.getByRole('link', { name: 'Geçen ay' });
    const params = new URL(link.getAttribute('href')!, 'https://example.invalid').searchParams;
    expect(params.get('period')).toBe('closed');
    expect(params.get('branch')).toBe('b1');
    expect(params.get('insurer')).toBe('i1');
    expect(params.get('from')).toMatch(/-01$/);
    expect(params.has('metric') || params.has('cursor')).toBe(false);
    fireEvent.click(link);
    await screen.findByRole('region', { name: 'Yenileme oranı' });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Geçen ay' }).getAttribute('aria-current')).toBe(
        'date',
      ),
    );
  });

  it('distinguishes no results from zero percent and never draws a nonzero slice for zero', async () => {
    const empty = mount('?period=due', { ...summary, counts: counts(0, 0, 0, 0) });
    const region = await screen.findByRole('region', { name: 'Yenileme oranı' });
    expect(region.textContent).toContain('Veri yok');
    expect(region.querySelector('[data-outcome]')).toBeNull();
    empty.unmount();
    mount('?period=due', { ...summary, counts: counts(10, 0, 0, 10) });
    const allOpen = await screen.findByRole('region', { name: 'Sonuç bekliyor' });
    expect(allOpen.querySelector('.analysis-hero-value')?.textContent).toBe('10 açık');
    expect(allOpen.querySelectorAll('[data-outcome]')).toHaveLength(1);
    expect(allOpen.querySelector('[data-outcome="open"]')?.getAttribute('stroke-dasharray')).toBe(
      '100 100',
    );
  });

  it('ranks loss reasons and shows how much of the old premium was kept', async () => {
    mount('?period=due&from=2026-12-01&to=2026-12-31');
    const reasons = await screen.findByRole('region', { name: 'Yenilenmeme nedenleri' });
    const links = within(reasons).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'Fiyat, 2 kayıt',
      'Diğer, 1 kayıt',
    ]);
    const premiums = screen.getByRole('region', { name: 'Primler' });
    expect(premiums.textContent).toContain('Eski primin %75 kadarı korundu');
    expect(screen.getByRole('region', { name: 'Sigorta şirketlerine göre' })).toBeTruthy();
  });

  it('counts closed work only in the closing-period view', async () => {
    mount('?period=closed&from=2026-12-01&to=2026-12-31');
    const overview = await screen.findByRole('region', { name: 'Yenileme oranı' });
    expect(within(overview).getByText('8 sonuçlanan işten 5 tanesi yenilendi')).toBeTruthy();
    expect(within(overview).queryByRole('link', { name: /^Açık/ })).toBeNull();
    expect(
      within(overview)
        .getByRole('link', { name: 'Sonuçlanan işler, 8 kayıt' })
        .getAttribute('href'),
    ).toContain('metric=closed');
  });
});

describe('phone display', () => {
  it('groups Turkish numbers and leaves others as typed', () => {
    expect(formatPhone('05352135803')).toBe('0535 213 58 03');
    expect(formatPhone('5352135803')).toBe('0535 213 58 03');
    expect(formatPhone('+905352135803')).toBe('+90 535 213 58 03');
    expect(formatPhone('905352135803')).toBe('0535 213 58 03');
    expect(formatPhone('0212 555 44 33')).toBe('0212 555 44 33');
    expect(formatPhone('+44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(formatPhone('123')).toBe('123');
  });
});
