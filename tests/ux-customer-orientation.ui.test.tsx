import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { AuthenticatedApp } from '../src/app/AuthenticatedApp';
vi.mock('../src/app/pages/customers/CustomerProfilePage', () => ({
  default: () => <h1>Müşteri kartı</h1>,
}));
function Destination() {
  const loc = useLocation();
  return <output>{loc.pathname + loc.search}</output>;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it.each([
  ['/customers/customer-1/advanced', '/customers/customer-1/advanced'],
  ['/customers/legacy?customerId=customer-1', '/customers/customer-1'],
  ['/policies/legacy?customerId=customer-1', '/policies/new?customerId=customer-1'],
  ['/policies/legacy?policyId=policy-1', '/policies/policy-1'],
])('uses the current screens for an old link %s', async (from, to) => {
  const fetcher = vi.fn(async () => new Response('{}', { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter initialEntries={[from]}>
      <Destination />
      <AuthenticatedApp
        session={{ state: 'NORMAL', isOwner: true, email: 'owner@example.test' }}
        busy={false}
        onLogout={() => {}}
        onReauth={() => {}}
        error=""
        renderPassword={() => null}
        reauth={null}
      />
    </MemoryRouter>,
  );
  await screen.findByText(to);
  if (to.startsWith('/customers/')) await screen.findByRole('heading', { name: 'Müşteri kartı' });
  expect(screen.queryByText(/Sorumlu|Atama/)).toBeNull();
  expect(fetcher.mock.calls.flat().join(' ')).not.toContain('assignment-options');
});
