// @vitest-environment jsdom
// O4 toplu atama çubuğu — sentetik veri.
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { TodayTaskDto } from '../src/shared/types';
import { BulkAssignBar } from '../src/app/pages/today-work/BulkAssignBar';
import { invalidateCsrfToken } from '../src/app/csrf';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invalidateCsrfToken();
});

const task = (n: number): TodayTaskDto => ({
  taskId: `t${n}`,
  renewalId: `r${n}`,
  customerId: `c${n}`,
  customerDisplayName: `Sentetik ${n}`,
  customerEmail: null,
  customerPhone: null,
  policyId: null,
  policyNumber: null,
  policyEndDate: null,
  title: 'Yenileme takibi',
  dueAt: '2026-12-08T09:00:00.000Z',
  assigneeMembershipId: null,
  taskVersion: n,
  renewalAssigneeMembershipId: null,
  renewalState: 'CONTACT_PENDING',
  renewalVersion: 10 + n,
  bucket: 'TODAY',
  isUnassigned: true,
});

function Harness({ onDone }: { onDone: (m: string) => void }) {
  const tasks = [task(1), task(2), task(3)];
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <BulkAssignBar
      selected={tasks.filter((t) => picked.includes(t.taskId))}
      loaded={tasks.length}
      onSelectAll={(all) => setPicked(all ? tasks.map((t) => t.taskId) : [])}
      onClear={() => setPicked([])}
      onDone={onDone}
    />
  );
}

it('tümünü seçer, uygun çalışanı listeler ve tek istekle sürümleriyle gönderir; hata sonrası aynı anahtarla yeniden dener', async () => {
  const posts: { body: string; key: string | null }[] = [];
  let failFirst = true;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/csrf-token') return Response.json({ success: true, data: { token: 'csrf' } });
    if (url.endsWith('/assignment-options'))
      return Response.json({
        success: true,
        data: [
          { membershipId: 'm-member', label: 'temsilci@example.invalid', membershipType: 'MEMBER' },
        ],
      });
    if (url === '/api/tasks/bulk-assign') {
      posts.push({
        body: String(init?.body),
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      if (failFirst) {
        failFirst = false;
        return Response.json({ success: false, error: { code: 'X' } }, { status: 503 });
      }
      return Response.json({ success: true, data: { count: 3 } });
    }
    throw new Error(`beklenmeyen istek ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const onDone = vi.fn();
  render(<Harness onDone={onDone} />);

  expect(screen.queryByRole('button', { name: 'Seçilenleri ata' })).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /Yüklenen 3 takibin tümü/u }));
  expect(screen.getByText('3 takip seçildi')).toBeTruthy();
  const select = screen.getByRole('combobox', {
    name: 'Atanacak çalışan',
  }) as unknown as HTMLSelectElement;
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/renewals/r1/tasks/t1/assignment-options',
    expect.anything(),
  );
  const button = screen.getByRole('button', { name: 'Seçilenleri ata' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(select, { target: { value: 'm-member' } });

  fireEvent.click(button);
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toMatch(/güvenle yeniden deneyebilirsiniz/u);
  fireEvent.click(screen.getByRole('button', { name: 'Seçilenleri ata' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());

  expect(posts).toHaveLength(2);
  expect(posts[0]!.key).toBeTruthy();
  expect(posts[1]!.key).toBe(posts[0]!.key);
  expect(JSON.parse(posts[0]!.body)).toEqual({
    assigneeMembershipId: 'm-member',
    items: [1, 2, 3].map((n) => ({
      renewalId: `r${n}`,
      taskId: `t${n}`,
      expectedRenewalVersion: 10 + n,
      expectedTaskVersion: n,
    })),
  });
  expect(onDone).toHaveBeenCalledWith('3 takip temsilci@example.invalid kişisine atandı.');
});
