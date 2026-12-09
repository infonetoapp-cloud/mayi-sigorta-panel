import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerCallFact } from '../src/app/pages/customers/CustomerCallFact';
import { invalidateCsrfToken } from '../src/app/csrf';

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), { status });
beforeEach(() => invalidateCsrfToken());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function server(storedPhone: string | null = null) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('csrf-token')) return reply({ token: 'csrf' });
    if (url === '/api/customers/c1' && !init?.method)
      return reply({ id: 'c1', version: 3, phone: storedPhone });
    if (url === '/api/customers/c1' && init?.method === 'PATCH')
      return reply({ id: 'c1', version: 4, phone: JSON.parse(String(init.body)).phone });
    throw Error('Unexpected ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
const fill = (value: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Telefon ekle' }));
  fireEvent.change(screen.getByLabelText('Telefon numarası'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
};

it('adds a missing phone in place and makes it callable', async () => {
  const fetcher = server();
  const added = vi.fn();
  render(
    <dl>
      <CustomerCallFact phone={null} customerId="c1" onPhoneAdded={added} />
    </dl>,
  );
  fill('0532 000 00 00');
  const link = await screen.findByRole('link', { name: '0532 000 00 00' });
  expect(link.getAttribute('href')).toBe('tel:05320000000');
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
  expect(JSON.parse(String(patch[1]!.body))).toEqual({
    expectedVersion: 3,
    phone: '0532 000 00 00',
  });
  expect(added).toHaveBeenCalledWith('0532 000 00 00');
});

it('shows a number a colleague already added instead of overwriting it', async () => {
  const fetcher = server('0212 111 11 11');
  render(
    <dl>
      <CustomerCallFact phone={null} customerId="c1" />
    </dl>,
  );
  fill('0532 000 00 00');
  await screen.findByRole('link', { name: '0212 111 11 11' });
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
});

it('refuses a number that is too short without writing', async () => {
  const fetcher = server();
  render(
    <dl>
      <CustomerCallFact phone={null} customerId="c1" />
    </dl>,
  );
  fill('12');
  await screen.findByText(/alan koduyla yazın/);
  expect(fetcher).not.toHaveBeenCalled();
});

it('copies an existing number', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(
    <dl>
      <CustomerCallFact phone="0532 000 00 00" customerId="c1" />
    </dl>,
  );
  expect(screen.queryByRole('button', { name: 'Telefon ekle' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Numarayı kopyala' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('0532 000 00 00'));
  await screen.findByRole('button', { name: 'Numara kopyalandı' });
});
