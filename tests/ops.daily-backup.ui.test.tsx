import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import OperationsReadinessPage from '../src/app/pages/OperationsReadinessPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['OK', 'Tamamlandı', 200],
  ['PENDING', 'Bekleniyor', 200],
  ['STALE', 'Gecikmiş', 503],
] as const)('shows daily backup times and the correct %s status', async (backup, label, status) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          data: {
            database: 'OK',
            schema: 'OK',
            renewals: 'IDLE',
            renewalLastCompletedDate: '2026-11-28',
            backup,
            backupCompletedAt: '2026-11-27T21:00:33.000Z',
            backupNextScheduledAt: '2026-11-28T21:00:00.000Z',
            documentJobs: 'IDLE',
            documentAccessEnabled: false,
            documentWorkerEnabled: true,
            documentScheduleEnabled: true,
            documentLastSuccessAt: null,
            checkedAt: '2026-11-28T11:26:00.000Z',
          },
        },
        { status },
      ),
    ),
  );
  render(
    <MemoryRouter>
      <OperationsReadinessPage />
    </MemoryRouter>,
  );
  const backupCard = (await screen.findByRole('heading', { name: 'Günlük yedek' })).closest('li')!;
  expect(within(backupCard).getByText(label)).toBeTruthy();
  expect([...backupCard.querySelectorAll('time')].map((time) => time.dateTime)).toEqual([
    '2026-11-27T21:00:33.000Z',
    '2026-11-28T21:00:00.000Z',
  ]);
  expect(within(backupCard).getByText(/Son doğrulanan yedek/)).toBeTruthy();
  expect(within(backupCard).getByText(/Sıradaki yedek/)).toBeTruthy();
  expect(within(backupCard).queryByText(/1 saatlik hedef/)).toBeNull();
  expect(!!within(backupCard).queryByText('Günlük yedek beklenen sürede tamamlanmadı.')).toBe(
    backup === 'STALE',
  );
});
