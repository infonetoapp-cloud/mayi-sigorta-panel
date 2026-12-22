import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AgencySettingsPanel } from '../src/app/components/AgencySettingsPanel';
import { CatalogsPanel } from '../src/app/components/CatalogsPanel';
import { AccessProvider } from '../src/app/access';
const reply = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function fixture() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      reply(
        url === '/api/agency/settings'
          ? {
              version: 1,
              timezone: 'Europe/Istanbul',
              defaultInsurerId: null,
              renewalWindowDays: 30,
            }
          : url === '/api/catalogs/selectable'
            ? {
                insurers: [{ id: 'i', name: 'Sentetik', code: 'S' }],
                branches: [{ id: 'b', name: 'Genel', code: 'G' }],
                products: [],
                paymentMethods: [],
                lossReasons: [],
              }
            : [{ id: 'i', name: 'Sentetik', code: 'S', status: 'ACTIVE', version: 1 }],
      ),
    ),
  );
}
function associated(name: string) {
  const field = screen.getByLabelText(name) as HTMLInputElement;
  expect(field.labels?.length).toBe(1);
  expect(field.labels?.[0]?.control).toBe(field);
  field.focus();
  expect(document.activeElement).toBe(field);
  return field;
}
it('associates product selectors and edit controls without changing catalog identities', async () => {
  fixture();
  render(<CatalogsPanel />);
  await screen.findByText('Sentetik');
  fireEvent.click(screen.getByRole('button', { name: 'Diğer kataloglar' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ürünler' }));
  });
  await screen.findByRole('rowheader', { name: /Sentetik/ });
  expect(associated('Sigorta şirketine göre göster').value).toBe('');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Yeni kayıt ekle' }));
  });
  expect(associated('Sigorta Şirketi').required).toBe(true);
  expect(associated('Sigorta Branşı').required).toBe(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Vazgeç' }));
  });
  fireEvent.click(screen.getByRole('button', { name: 'Düzenle' }));
  associated('Kayıt adı');
  associated('Sigorta Branşı');
  const code = screen.getByLabelText('Sabit kayıt kodu') as HTMLInputElement;
  expect(code.labels?.[0]?.control).toBe(code);
  expect(code.disabled).toBe(true);
  expect(code.value).toBe('S');
});
it('associates all agency settings names and connects required field validation', async () => {
  fixture();
  render(<AgencySettingsPanel />);
  await screen.findByRole('button', { name: 'Ayarları Kaydet' });
  associated('Varsayılan sigorta şirketi');
  const timezone = associated('Saat dilimi');
  const days = associated('Vade öncesi takip (gün)');
  expect(timezone.required).toBe(true);
  expect(days.required).toBe(true);
  fireEvent.change(timezone, { target: { value: 'invalid/timezone' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ayarları Kaydet' }));
  expect(timezone.getAttribute('aria-invalid')).toBe('true');
  expect(
    document.getElementById(timezone.getAttribute('aria-describedby')!)?.textContent,
  ).toContain('Geçerli bir saat dilimi');
  fireEvent.change(days, { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ayarları Kaydet' }));
  expect(days.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(days.getAttribute('aria-describedby')!)?.textContent).toContain(
    '1 ile 120 gün arasında olmalı',
  );
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
});
it('names catalog create/edit controls and associates validation without changing the request', async () => {
  fixture();
  render(<CatalogsPanel />);
  await screen.findByText('Sentetik');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Yeni kayıt ekle' }));
  });
  const code = associated('Kayıt kodu');
  const name = associated('Kayıt adı');
  expect(code.required).toBe(true);
  expect(name.required).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
  expect(code.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(code.getAttribute('aria-describedby')!)?.textContent).toContain(
    'Kod ve ad alanlarını doldurun.',
  );
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('keeps the default insurer editable and explains how to switch before deactivating', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply([
        { id: 'd', name: 'Birinci', code: 'D', status: 'ACTIVE', version: 1, isDefault: true },
        { id: 's', name: 'İkinci', code: 'S', status: 'ACTIVE', version: 1, isDefault: false },
      ]),
    ),
  );
  render(<CatalogsPanel />);
  await screen.findByText(/önce Acente Ayarları/);
  expect(screen.getAllByRole('button', { name: 'Düzenle' })).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Pasifleştir' }).closest('tr')?.textContent).toContain(
    'İkinci',
  );
});

it('shows catalogs and settings read-only to a member who cannot change them', async () => {
  fixture();
  const { unmount } = render(
    <AccessProvider owner={false} permissions={['customer.read']}>
      <CatalogsPanel />
    </AccessProvider>,
  );
  await screen.findByText('Sentetik');
  expect(screen.queryByRole('button', { name: 'Yeni kayıt ekle' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Düzenle' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Pasifleştir' })).toBeNull();
  unmount();
  render(
    <AccessProvider owner={false} permissions={['customer.read']}>
      <AgencySettingsPanel />
    </AccessProvider>,
  );
  await screen.findByText(/yalnız acente sahibi ya da ayar izni olan kişi/);
  expect(screen.queryByRole('button', { name: 'Ayarları Kaydet' })).toBeNull();
  expect(screen.getByLabelText('Vade öncesi takip (gün)').matches(':disabled')).toBe(true);
});
it('keeps catalog actions for a member with catalog.manage', async () => {
  fixture();
  render(
    <AccessProvider owner={false} permissions={['catalog.manage']}>
      <CatalogsPanel />
    </AccessProvider>,
  );
  await screen.findByText('Sentetik');
  expect(screen.getByRole('button', { name: 'Yeni kayıt ekle' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Düzenle' })).toBeTruthy();
});
