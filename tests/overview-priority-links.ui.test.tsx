import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import OverviewPage from '../src/app/pages/OverviewPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('keeps the owner’s operations link while removing the workload summary shortcut', () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  );
  render(
    <MemoryRouter>
      <OverviewPage owner />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'İşletim durumu' }).getAttribute('href')).toBe(
    '/ops/readiness',
  );
  expect(screen.queryByRole('link', { name: 'İş yükü özeti' })).toBeNull();
});
it('opens the existing authorized workflow for each priority task type', async () => {
  const common = {
    customerId: 'customer',
    customerDisplayName: 'Sentetik Müşteri',
    dueAt: '2026-11-21T10:00:00.000Z',
    taskVersion: 1,
    assigneeMembershipId: 'member',
    bucket: 'OVERDUE',
    isUnassigned: false,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          items: [
            {
              ...common,
              kind: 'GENERAL',
              taskId: 'general/one',
              title: 'Genel takip',
              caseId: null,
              branchName: null,
            },
            {
              ...common,
              kind: 'GENERAL',
              taskId: 'general-two',
              title: 'Teklif takibi',
              caseId: 'sale/one',
              branchName: null,
            },
            {
              ...common,
              taskId: 'renewal/one',
              title: 'Yenileme takibi',
              renewalId: 'renewal',
              renewalVersion: 1,
              renewalState: 'CONTACT_PENDING',
              renewalAssigneeMembershipId: 'member',
              customerEmail: null,
              customerPhone: null,
              policyId: null,
              policyNumber: null,
              policyEndDate: null,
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
          todayLocalDate: '2026-11-21',
          now: '2026-11-21T11:00:00.000Z',
        },
      }),
    ),
  );
  render(
    <MemoryRouter>
      <OverviewPage owner={false} />
    </MemoryRouter>,
  );
  const other = within(await screen.findByRole('region', { name: 'Bana atanan takipler' }));
  expect(other.getByRole('link', { name: /Genel takip.*Görevi aç/ }).getAttribute('href')).toBe(
    '/tasks/general%2Fone',
  );

  expect(
    other.getByRole('link', { name: /Teklif takibi.*Teklif çalışmasını aç/ }).getAttribute('href'),
  ).toBe('/sales-cases/sale%2Fone');
  expect(
    other.getByRole('link', { name: /Yenileme takibi.*Görüşmeyi aç/ }).getAttribute('href'),
  ).toBe('/today-work?task=renewal%2Fone&queue=WORK&work=communication');
  expect(other.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('Bana atanan yenileme').nextElementSibling?.textContent).toBe('1');
  expect(screen.getByText('Bana atanan takip').nextElementSibling?.textContent).toBe('3');
  expect(screen.queryByRole('region', { name: 'Öncelikli yenilemeler' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'İşletim durumu' })).toBeNull();
});
