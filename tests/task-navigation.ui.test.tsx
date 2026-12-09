// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import TodayWorkPage from '../src/app/pages/today-work/TodayWorkPage';
import { useTaskQueue } from '../src/app/pages/today-work/use-task-queue';
import {
  WorkNavigationProvider,
  ReturnToWork,
  useWorkNavigation,
} from '../src/app/pages/today-work/work-navigation';
import { CustomerHistory } from '../src/app/pages/customers/CustomerHistory';
import { invalidateCsrfToken } from '../src/app/csrf';
import type { TodayTaskDto, TodayTasksResponseData } from '../src/shared/types';
vi.mock('../src/app/pages/today-work/RenewalInteractionsSection', () => ({
  RenewalInteractionsSection: () => null,
}));
const task = (id: string): TodayTaskDto => ({
  taskId: id,
  renewalId: 'r-' + id,
  customerId: 'c-' + id,
  customerDisplayName: 'Müşteri ' + id,
  customerEmail: id + '@demo.invalid',
  customerPhone: null,
  policyId: 'p-' + id,
  policyNumber: 'POL-' + id,
  policyEndDate: '2026-11-01',
  title: 'Takip ' + id,
  dueAt: '2026-10-20T09:00:00.000Z',
  assigneeMembershipId: 'me',
  taskVersion: 1,
  renewalVersion: 1,
  renewalAssigneeMembershipId: 'me',
  renewalState: 'CONTACT_PENDING',
  bucket: 'TODAY',
  isUnassigned: false,
});
const data: TodayTasksResponseData = {
  items: [task('a'), task('b')],
  unassignedItems: [],
  nextCursor: null,
  hasMore: false,
  unassignedNextCursor: null,
  unassignedHasMore: false,
  canSeeUnassigned: false,
  canAssign: false,
  timezone: 'Europe/Istanbul',
  todayLocalDate: '2026-10-20',
  now: '2026-10-20T08:00:00.000Z',
};
const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data: value }), { status });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function Controls() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => void navigate(-1)}>Geri</button>
      <button onClick={() => void navigate(1)}>İleri</button>
    </>
  );
}
function mount(entry = '/today-work', denied = false) {
  const fetcher = vi.fn(async (url: string) =>
    url.includes('/context')
      ? reply({ ...data, items: [task('a')] }, denied ? 404 : 200)
      : reply(data),
  );
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter initialEntries={[entry]}>
      <WorkNavigationProvider>
        <Controls />
        <Routes>
          <Route path="/today-work" element={<TodayWorkPage owner={false} />} />
          <Route
            path="/customers/:id"
            element={
              <>
                <p>Müşteri kaydı</p>
                <ReturnToWork />
              </>
            }
          />
          <Route
            path="/policies/:id"
            element={
              <>
                <p>Poliçe kaydı</p>
                <ReturnToWork />
              </>
            }
          />
        </Routes>
      </WorkNavigationProvider>
    </MemoryRouter>,
  );
  return fetcher;
}
it.each(['UNASSIGNED', 'REASSIGNMENT'])(
  'opens an old %s task link through the current work queue',
  async (oldQueue) => {
    const fetcher = mount('/today-work?task=a&queue=' + oldQueue);
    await screen.findByText('a@demo.invalid');
    expect(
      fetcher.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/tasks/')),
    ).toEqual(['/api/tasks/today?limit=20', '/api/tasks/a/context?queue=WORK']);
  },
);
function revealCustomerDetails() {
  screen
    .getByText('Müşteri ve poliçe ayrıntıları', { selector: 'summary' })
    .closest('details')!.open = true;
}

it('opens a colleague’s shared context without showing it in the personal queue', async () => {
  const shared = { ...task('shared'), assigneeMembershipId: 'colleague' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.includes('/api/tasks/shared/context')
        ? reply({ ...data, items: [shared], sharedTaskId: shared.taskId })
        : reply(data),
    ),
  );
  render(
    <MemoryRouter initialEntries={['/today-work?task=shared&queue=WORK']}>
      <WorkNavigationProvider>
        <Routes>
          <Route path="/today-work" element={<TodayWorkPage owner={false} />} />
        </Routes>
      </WorkNavigationProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Müşteri shared' });
  fireEvent.click(screen.getByRole('button', { name: 'Görev listesine dön' }));
  const queue = screen.getByLabelText('Görev kuyruğu');
  expect(within(queue).getByRole('button', { name: /Müşteri a/ })).toBeTruthy();
  expect(within(queue).queryByRole('button', { name: /Müşteri shared/ })).toBeNull();
});

it('restores exactly Task A after customer navigation and browser Back', async () => {
  const fetcher = mount();
  fireEvent.click(await screen.findByRole('button', { name: /Müşteri a/ }));
  fireEvent.click(screen.getByRole('link', { name: 'Müşteri profilini aç' }));
  await screen.findByText('Müşteri kaydı');
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  await screen.findByText('a@demo.invalid');
  expect(screen.queryByText('b@demo.invalid')).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes('/tasks/a/context'))).toBe(true);
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Müşteri profilini aç' })),
  );
});
it('restores the bounded operation scroll with the same Task rather than full-page scrolling', async () => {
  vi.stubGlobal('scrollTo', vi.fn());
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /Müşteri a/ }));
  const area = document.querySelector('.crm-operation-region') as HTMLElement;
  area.scrollTop = 175;
  revealCustomerDetails();
  fireEvent.click(screen.getByRole('link', { name: 'Müşteri profilini aç' }));
  await screen.findByText('Müşteri kaydı');
  fireEvent.click(screen.getByRole('link', { name: 'Seçili takibe dön' }));
  await screen.findByText('a@demo.invalid');
  await waitFor(() => expect(document.querySelector('.crm-operation-region')?.scrollTop).toBe(175));
});
it('returns from a completed renewal policy to the filtered list without selecting an open task', async () => {
  const first = '/api/tasks/today?limit=20&q=POL-b';
  const next = first + '&cursor=later';
  const fetcher = vi.fn(async (url: string) =>
    reply({
      ...data,
      items: [task(url === first ? 'b' : 'c')],
      hasMore: url === first,
      nextCursor: url === first ? 'later' : null,
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  function ClosedPolicy() {
    useWorkNavigation()?.entries.set('receipt', {
      taskId: 'a',
      queue: 'WORK',
      pageUrls: [first, next],
      pageScroll: 0,
      queueScroll: 36,
      returnFocus: 'closed-task',
      queueSearch: 'POL-b',
      appliedSearch: 'POL-b',
      queueBucket: 'TODAY',
      sections: {},
    });
    return <ReturnToWork />;
  }
  render(
    <MemoryRouter
      initialEntries={[{ pathname: '/policies/new', state: { workReturn: 'receipt' } }]}
    >
      <WorkNavigationProvider>
        <Routes>
          <Route path="/policies/new" element={<ClosedPolicy />} />
          <Route path="/today-work" element={<TodayWorkPage owner={false} />} />
        </Routes>
      </WorkNavigationProvider>
    </MemoryRouter>,
  );
  const back = screen.getByRole('link', { name: 'Takip kuyruğuna dön' });
  expect(back.getAttribute('href')).toBe('/today-work');
  fireEvent.click(back);
  await screen.findByRole('button', { name: /Müşteri b/ });
  expect(screen.getByLabelText<HTMLInputElement>('Yüklü takiplerde ara').value).toBe('POL-b');
  expect(screen.getByRole('button', { name: 'Bugün' }).getAttribute('aria-pressed')).toBe('true');
  await waitFor(() => {
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([first, next]);
    expect(document.querySelector('.today-queue > [data-slot="card-content"]')?.scrollTop).toBe(36);
  });
  expect(screen.getByText('Bir takip seçin')).toBeTruthy();
});
it('supports a direct link and a fresh authorized read instead of first-row selection', async () => {
  mount('/today-work?task=a&queue=WORK');
  await screen.findByText('a@demo.invalid');
  expect(screen.queryByText('b@demo.invalid')).toBeNull();
});
it('keeps accepted-write readback GET-only when a restored Task disappears from the open context endpoint', async () => {
  let closed = false;
  const fetcher = vi.fn(async (url: string) =>
    url.includes('/context')
      ? reply({ ...data, items: [task('a')] }, closed ? 404 : 200)
      : reply({ ...data, items: closed ? [task('b')] : [task('a'), task('b')] }),
  );
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() =>
    useTaskQueue(false, {
      taskId: 'a',
      queue: 'WORK',
      pageUrls: [],
    }),
  );
  await waitFor(() => expect(view.result.current.restoredSelection?.id).toBe('a'));
  closed = true;
  const result = await view.result.current.readOperation('a', new AbortController().signal);
  expect(result.current).toBeUndefined();
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('/api/tasks/today?limit=20');
});
it('returns to the original conversation and replans from that row after verified reads', async () => {
  invalidateCsrfToken();
  let completed = false;
  let planned = false;
  let releaseQueue!: () => void;
  const queueReadback = new Promise<void>((resolve) => (releaseQueue = resolve));
  const historyUrl = '/api/customers/c-a/history?cursor=older';
  const result = {
    renewalId: 'r-a',
    completedTaskId: 'a',
    completedTaskVersion: 2,
    renewalVersion: 1,
    completedAt: '2026-10-20T10:00:00.000Z',
  };
  const planResult = {
    renewalId: 'r-a',
    taskId: 'new-a',
    dueAt: '2099-10-23T10:00:00.000Z',
    taskVersion: 1,
    renewalVersion: 1,
    plannedAt: '2026-10-20T10:05:00.000Z',
  };
  let activeDue = planResult.dueAt;
  let activeVersion = 1;
  let cancelled = false;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === historyUrl) {
      const interaction = {
        kind: 'INTERACTION',
        occurredAt: '2026-10-19T09:00:00.000Z',
        outcome: 'CONTACT_CONFIRMED',
        contactName: null,
      };
      return reply({
        items: [
          { ...interaction, id: 'other', content: 'Başka görüşme', followup: null },
          {
            ...interaction,
            id: 'original',
            content: 'İlk görüşme notu',
            followup: {
              dueAt: task('a').dueAt,
              taskId: completed ? null : 'a',
              status: completed ? 'COMPLETED' : 'OPEN',
              planFrom:
                completed && !planned
                  ? {
                      taskId: 'a',
                      renewalId: 'r-a',
                      taskVersion: 2,
                      renewalVersion: 1,
                      dueAt: task('a').dueAt,
                    }
                  : null,
              planned: planned
                ? {
                    taskId: cancelled ? null : 'new-a',
                    dueAt: activeDue,
                    status: cancelled ? 'CANCELLED' : 'OPEN',
                    cancelledTaskId: cancelled ? 'new-a' : null,
                    restore: cancelled
                      ? {
                          taskId: 'new-a',
                          renewalId: 'r-a',
                          taskVersion: activeVersion,
                          renewalVersion: 1,
                          dueAt: activeDue,
                        }
                      : null,
                    edit: cancelled
                      ? null
                      : {
                          taskId: 'new-a',
                          renewalId: 'r-a',
                          dueAt: activeDue,
                          taskVersion: activeVersion,
                          renewalVersion: 1,
                        },
                  }
                : null,
            },
          },
        ],
        nextCursor: null,
      });
    }
    if (url === '/api/csrf-token') return reply({ token: 'demo' });
    if (url === '/api/renewals/r-a/tasks/a/complete' && init?.method === 'POST') {
      if (JSON.parse(String(init.body)).planOnly) {
        planned = true;
        return reply(planResult);
      }
      completed = true;
      return reply(result);
    }
    if (url === '/api/renewals/r-a/tasks/new-a/reschedule' && init?.method === 'POST') {
      activeDue = JSON.parse(String(init.body)).dueAt;
      activeVersion++;
      return reply({
        renewalId: 'r-a',
        taskId: 'new-a',
        dueAt: activeDue,
        taskVersion: activeVersion,
        renewalVersion: 1,
        updatedAt: '2026-10-20T10:10:00.000Z',
      });
    }
    if (url === '/api/renewals/r-a/tasks/new-a/cancel' && init?.method === 'POST') {
      cancelled = true;
      activeVersion++;
      return reply({
        renewalId: 'r-a',
        taskId: 'new-a',
        taskVersion: activeVersion,
        renewalVersion: 1,
        cancelledAt: '2026-10-20T10:15:00.000Z',
      });
    }
    if (url === '/api/renewals/r-a/tasks/new-a/restore' && init?.method === 'POST') {
      cancelled = false;
      activeVersion++;
      return reply({
        renewalId: 'r-a',
        taskId: 'new-a',
        taskVersion: activeVersion,
        dueAt: activeDue,
        renewalVersion: 1,
        updatedAt: '2026-10-20T10:20:00.000Z',
      });
    }
    if (url === '/api/renewals/r-a/operation-context')
      return reply({
        ...task('new-a'),
        renewalId: planResult.renewalId,
        dueAt: activeDue,
        taskVersion: activeVersion,
      });
    if (url.includes('/context'))
      return reply({ ...data, items: [task('a')] }, completed ? 404 : 200);
    if (url.startsWith('/api/tasks/today?')) {
      if (completed) await queueReadback;
      return reply({ ...data, items: completed ? [task('b')] : data.items });
    }
    return reply({}, 404);
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter initialEntries={['/customers/c-a?section=history&historyAfter=older']}>
      <WorkNavigationProvider>
        <Routes>
          <Route path="/today-work" element={<TodayWorkPage owner={false} />} />
          <Route
            path="/customers/c-a"
            element={
              <CustomerHistory customerId="c-a" archived={false} positionReady composing={false} />
            }
          />
        </Routes>
      </WorkNavigationProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('link', { name: 'Takibi aç' }));
  const complete = await screen.findByRole('button', { name: 'Takibi tamamla' });
  expect(screen.queryByLabelText('Yeni takip zamanı (İstanbul)')).toBeNull();
  fireEvent.click(complete);
  // A completed follow-up is read back from the queue directly (no 404 detour to recover from).
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('/api/tasks/today?'))).toBe(
      true,
    ),
  );
  expect(screen.queryByText('Tamamlandı', { exact: true })).toBeNull();
  releaseQueue();

  const note = await screen.findByText('İlk görüşme notu', { exact: true });
  const row = within(note.closest('li')!);
  const badge = row.getByText('Tamamlandı', { exact: true });
  await waitFor(() => expect(document.activeElement).toBe(badge));
  expect(row.queryByRole('link', { name: 'Takibi aç' })).toBeNull();
  expect(row.getByText('Sonraki takip')).toBeTruthy();
  expect(fetcher.mock.calls.filter(([url]) => url === historyUrl)).toHaveLength(2);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);

  const plan = row.getByRole('button', { name: 'Yeni takip planla' });
  fireEvent.click(plan);
  const date = row.getByLabelText('Yeni takip zamanı (İstanbul)');
  expect(document.activeElement).toBe(date);
  fireEvent.click(row.getByRole('button', { name: 'Vazgeç' }));
  expect(row.queryByRole('form', { name: 'Yeni takip planı' })).toBeNull();
  fireEvent.click(row.getByRole('button', { name: 'Yeni takip planla' }));
  fireEvent.change(row.getByLabelText('Yeni takip zamanı (İstanbul)'), {
    target: { value: '2099-10-23T13:00:00' },
  });
  fireEvent.click(row.getByRole('button', { name: 'Takibi planla' }));
  const nextTask = await row.findByRole('link', { name: 'Takibi aç' });
  await waitFor(() => expect(document.activeElement).toBe(nextTask));
  expect(nextTask.getAttribute('href')).toBe('/today-work?task=new-a&queue=WORK&work=task');
  expect(row.getByText('Tamamlandı', { exact: true })).toBeTruthy();
  expect(row.getByText('Yeni takip planlandı.')).toBeTruthy();
  expect(row.queryByRole('button', { name: 'Yeni takip planla' })).toBeNull();
  expect(fetcher.mock.calls.filter(([url]) => url === historyUrl)).toHaveLength(3);
  fireEvent.click(row.getByRole('button', { name: 'Tarihi değiştir' }));
  const field = row.getByLabelText<HTMLInputElement>('Takip zamanı (İstanbul)');
  expect(field.value).toBe('2099-10-23T13:00');
  fireEvent.change(field, { target: { value: '2099-10-25T16:45' } });
  fireEvent.click(row.getByRole('button', { name: 'Tarihi kaydet' }));
  await row.findByText('Takip zamanı güncellendi.');
  expect(row.getByText(/25 Eki 2099.*16:45/)).toBeTruthy();
  expect(row.getByRole('link', { name: 'Takibi aç' }).getAttribute('href')).toBe(
    '/today-work?task=new-a&queue=WORK&work=task',
  );
  fireEvent.click(row.getByRole('button', { name: 'Takibi iptal et' }));
  const cancelForm = within(row.getByRole('form', { name: 'Takip iptal formu' }));
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/cancel'))).toHaveLength(0);
  fireEvent.click(cancelForm.getByRole('button', { name: 'Vazgeç' }));
  await waitFor(() =>
    expect(document.activeElement).toBe(row.getByRole('button', { name: 'Takibi iptal et' })),
  );
  fireEvent.click(row.getByRole('button', { name: 'Takibi iptal et' }));
  fireEvent.click(
    within(row.getByRole('form', { name: 'Takip iptal formu' })).getByRole('button', {
      name: 'Takibi iptal et',
    }),
  );
  const cancelledBadge = await row.findByText('İptal edildi', { exact: true });
  expect(cancelledBadge.getAttribute('data-tone')).toBe('danger');
  await waitFor(() => expect(document.activeElement).toBe(cancelledBadge));
  expect(row.getByText('Tamamlandı', { exact: true })).toBeTruthy();
  expect(row.queryByRole('link', { name: 'Takibi aç' })).toBeNull();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/cancel'))).toHaveLength(1);
  fireEvent.click(row.getByRole('button', { name: 'İptali geri al' }));
  const restoreForm = within(row.getByRole('form', { name: 'Takibi geri alma formu' }));
  expect(restoreForm.getByText(/25 Eki 2099.*16:45/)).toBeTruthy();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/restore'))).toHaveLength(0);
  fireEvent.click(restoreForm.getByRole('button', { name: 'Takibi geri al' }));
  await row.findByText('Takip kuyruğuna geri alındı.');
  const restored = row.getByRole('link', { name: 'Takibi aç' });
  expect(restored.getAttribute('href')).toBe('/today-work?task=new-a&queue=WORK&work=task');
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(row.queryByText('İptal edildi', { exact: true })).toBeNull();
});
it('opens the relevant section from a nonsensitive reload/deep-link hint', async () => {
  mount('/today-work?task=a&queue=WORK&work=outcomes');
  await screen.findByText('a@demo.invalid');
  expect(screen.getByRole('button', { name: 'Sonuç' }).getAttribute('aria-pressed')).toBe('true');
});
it('opens old offer links in the call panel that now holds the offer amounts', async () => {
  mount('/today-work?task=a&queue=WORK&work=quotes');
  await screen.findByText('a@demo.invalid');
  expect(screen.getByRole('button', { name: 'Görüşme sonrası' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
});
it('retries a wrong successful context without losing the original Task identity', async () => {
  let attempt = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.includes('/context')
        ? reply({ ...data, items: [task(++attempt === 1 ? 'b' : 'a')] })
        : reply(data),
    ),
  );
  render(
    <MemoryRouter initialEntries={['/today-work?task=a&queue=WORK']}>
      <TodayWorkPage owner={false} />
    </MemoryRouter>,
  );
  const retry = await screen.findByRole('button', { name: 'Aynı sayfayı yeniden dene' });
  expect(screen.queryByText('b@demo.invalid')).toBeNull();
  fireEvent.click(retry);
  await screen.findByText('a@demo.invalid');
  expect(screen.queryByText('b@demo.invalid')).toBeNull();
});
it('resumes later bookmarked pages and the exact task after an earlier malformed page', async () => {
  const first = '/api/tasks/today?limit=20';
  const next = first + '&cursor=later';
  const exact = '/api/tasks/c/context?queue=WORK';
  let firstReads = 0;
  const fetcher = vi.fn(async (url: string) => {
    if (url === first)
      return reply({
        ...data,
        items: ++firstReads === 1 ? [null] : [task('a')],
        hasMore: true,
        nextCursor: 'later',
      });
    return reply({ ...data, items: [task('c')] });
  });
  vi.stubGlobal('fetch', fetcher);
  const hook = renderHook(() =>
    useTaskQueue(false, {
      taskId: 'c',
      queue: 'WORK',
      pageUrls: [first, next],
    }),
  );
  await waitFor(() => expect(hook.result.current.failure).toBeDefined());
  expect(hook.result.current.restoredSelection).toBeUndefined();
  act(() => hook.result.current.retry());
  await waitFor(() => expect(hook.result.current.restoredSelection?.id).toBe('c'));
  expect(hook.result.current.data?.items.map((row) => row.taskId)).toEqual(['a', 'c']);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([first, first, next, exact]);
});
it('shows unavailable when exact A is closed or unauthorized without selecting B', async () => {
  mount('/today-work?task=a&queue=WORK', true);
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Başka bir takip otomatik seçilmedi',
  );
  expect(screen.queryByText('a@demo.invalid')).toBeNull();
  expect(screen.queryByText('b@demo.invalid')).toBeNull();
  expect(screen.getByText('Bir takip seçin')).toBeTruthy();
});
it('restores open workspace sections through explicit return and supports browser Forward', async () => {
  mount();
  await screen.findByRole('button', { name: /Müşteri a/ });
  fireEvent.change(screen.getByLabelText('Yüklü takiplerde ara'), { target: { value: 'POL-a' } });
  fireEvent.click(screen.getByRole('button', { name: 'Bugün' }));
  fireEvent.click(screen.getByRole('button', { name: /Müşteri a/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Sonuç' }));
  revealCustomerDetails();
  fireEvent.click(screen.getByRole('link', { name: 'Poliçeyi aç' }));
  await screen.findByText('Poliçe kaydı');
  fireEvent.click(screen.getByRole('link', { name: 'Seçili takibe dön' }));
  await screen.findByText('a@demo.invalid');
  expect(screen.getByLabelText<HTMLInputElement>('Yüklü takiplerde ara').value).toBe('POL-a');

  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Poliçeyi aç' })),
  );
  expect(screen.getByRole('button', { name: 'Sonuç' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Geri' }));
  await screen.findByText('Poliçe kaydı');
  fireEvent.click(screen.getByRole('button', { name: 'İleri' }));
  await screen.findByText('a@demo.invalid');
});
