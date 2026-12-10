// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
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
function mount(search: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(summary)),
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
  it('leads with the renewal rate and a result bar whose figures are links', async () => {
    mount('?period=due&from=2026-12-01&to=2026-12-31');
    const overview = await screen.findByRole('region', { name: 'Yenileme oranı' });
    expect(overview.querySelector('.analysis-hero-value')?.textContent).toBe('%50');
    expect(within(overview).getByText('10 yenilemeden 5 tanesi yenilendi')).toBeTruthy();
    const lost = within(overview).getByRole('link', { name: /^Yenilenmeyen, 3 kayıt, %30$/ });
    expect(lost.getAttribute('href')).toContain('metric=lost');
    expect(within(overview).getByRole('link', { name: /^Açık, 2 kayıt/ })).toBeTruthy();
    // Bar order keeps green and red apart: won, open, lost.
    const segments = overview.querySelectorAll('.analysis-bar--tall .analysis-segment');
    expect([...segments].map((s) => s.className.split('--')[1])).toEqual(['won', 'open', 'lost']);
    expect(overview.querySelector('.analysis-bar')?.getAttribute('aria-hidden')).toBe('true');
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
    // Longest bar belongs to the largest branch.
    const widths = rows
      .slice(0, 2)
      .map((row) => (row.querySelector('.analysis-bar') as HTMLElement).style.inlineSize);
    expect(widths).toEqual(['max(100%, 0.75rem)', 'max(66.66666666666666%, 0.75rem)']);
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
    expect(within(overview).getByRole('link', { name: 'Sonuçlanan işler, 8 kayıt' })).toBeTruthy();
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
