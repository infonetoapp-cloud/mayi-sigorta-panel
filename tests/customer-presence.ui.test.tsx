import { afterEach, it, vi, expect } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AccessProvider } from '../src/app/access';
import { CustomerCallFact } from '../src/app/pages/customers/CustomerCallFact';
import { CustomerActivity } from '../src/app/pages/customers/CustomerPresence';
import { invalidateCsrfToken } from '../src/app/csrf';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  invalidateCsrfToken();
});
const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const frame = (id: string, active = true) => (
  <AccessProvider owner={false} permissions={['customer.read']} activeSession={active}>
    <CustomerActivity customerId={id} />
    <dl>
      <CustomerCallFact phone="05320000000" customerId={id} />
    </dl>
  </AccessProvider>
);
it('shows only the other names, leaves on hiding, resumes on return and never intercepts phone links', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/csrf-token') return reply({ token: 'token' });
    calls.push(url + ':' + JSON.parse(String(init?.body)).action);
    return reply({ viewers: ['Ayşe', 'Ali'] });
  });
  const { rerender } = render(frame('one', false));
  expect(calls).toHaveLength(0);
  await act(async () => {
    rerender(frame('one'));
  });
  expect(screen.getByRole('status').textContent).toBe(
    'Ayşe ve Ali şu an bu müşteriyi görüntülüyor.',
  );
  expect(screen.queryByRole('button', { name: /arıyorum|aramayı/i })).toBeNull();
  const phone = screen.getByRole('link');
  expect(phone.getAttribute('href')).toBe('tel:05320000000');
  let blocked = true;
  document.addEventListener(
    'click',
    (event) => {
      blocked = event.defaultPrevented;
      event.preventDefault();
    },
    { once: true },
  );
  fireEvent.click(phone);
  expect(blocked).toBe(false);
  expect(calls).toEqual(['/api/customers/one/presence:watch']);
  hidden.mockReturnValue(true);
  await act(async () => {
    fireEvent(document, new Event('visibilitychange'));
  });
  expect(calls.at(-1)).toBe('/api/customers/one/presence:leave');
  expect(screen.queryByRole('status')).toBeNull();
  const count = calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(calls.length).toBe(count);
  hidden.mockReturnValue(false);
  await act(async () => {
    fireEvent(document, new Event('visibilitychange'));
  });
  expect(calls.at(-1)).toBe('/api/customers/one/presence:watch');
  await act(async () => {
    rerender(frame('two'));
  });
  expect(calls.slice(-2)).toEqual([
    '/api/customers/one/presence:leave',
    '/api/customers/two/presence:watch',
  ]);
});
it('ignores late replies and leaves the phone available on a failed presence refresh', async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/csrf-token') return reply({ token: 'token' });
    if (url.includes('/one/') && JSON.parse(String(init?.body)).action === 'watch')
      return new Promise<Response>((done) => {
        resolve = done;
      });
    return new Response('', { status: 503 });
  });
  const { rerender } = render(frame('one'));
  await waitFor(() => expect(resolve).toBeTypeOf('function'));
  await act(async () => {
    rerender(frame('two'));
  });
  await act(async () => resolve(reply({ viewers: ['Ayşe'] })));
  expect(screen.queryByText(/Ayşe/)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('link').getAttribute('href')).toBe('tel:05320000000');
});
