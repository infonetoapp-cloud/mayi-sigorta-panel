// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../src/app/App', () => ({ invalidateCsrfToken: vi.fn() }));
import { PersonnelPanel } from '../src/app/components/PersonnelPanel';
import { createFullPersonnelGrants, FULL_PERSONNEL_TEMPLATE } from '../src/shared/permissions';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('does not reuse an abandoned restricted identity when the next form defaults to full grants', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: { personnel: [], nextCursor: null } })),
  );
  render(<PersonnelPanel />);
  await screen.findByText('Çalışan hesabı bulunamadı.');
  for (const action of ['Vazgeç', 'Personel listesine dön']) {
    fireEvent.click(screen.getByRole('button', { name: 'Personel oluştur' }));
    expect((screen.getByLabelText('Ad soyad') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Giriş e-postası') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Ad soyad'), { target: { value: 'Örnek Kişi' } });
    fireEvent.change(screen.getByLabelText('Giriş e-postası'), {
      target: { value: 'ornek@example.invalid' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Kısıtlı yetkiler ver' }));
    fireEvent.click(screen.getByRole('button', { name: action }));
  }
  fireEvent.click(screen.getByRole('button', { name: 'Personel oluştur' }));
  expect((screen.getByLabelText('Giriş e-postası') as HTMLInputElement).value).toBe('');
  expect(
    (screen.getByRole('radio', { name: 'Tüm yetkileri ver' }) as HTMLInputElement).checked,
  ).toBe(true);
});
it('defaults to full worker grants and keeps an editable restricted draft', async () => {
  const fetcher = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path === '/api/auth/csrf-token') return Response.json({ data: { token: 'csrf' } });
    if (path === '/api/personnel/owner/grants')
      return Response.json({ data: { grantEvidenceToken: 'grant' } });
    if (path === '/api/personnel/owner/commands')
      return Response.json({ data: { temporaryPassword: 'synthetic' } }, { status: 201 });
    return Response.json({ data: { personnel: [], nextCursor: null } });
  });
  vi.stubGlobal('fetch', fetcher);
  render(<PersonnelPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Personel oluştur' }));
  const full = screen.getByRole('radio', { name: 'Tüm yetkileri ver' }) as HTMLInputElement;
  const restricted = screen.getByRole('radio', {
    name: 'Kısıtlı yetkiler ver',
  }) as HTMLInputElement;
  expect(full.checked).toBe(true);
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(restricted);
  expect(restricted.checked).toBe(true);
  expect(screen.queryByRole('checkbox', { name: /Acente Alacak/ })).toBeNull();
  expect(
    createFullPersonnelGrants()
      .filter((g) => g.permission_code.startsWith('finance.'))
      .map((g) => g.permission_code),
  ).toEqual(['finance.read', 'finance.manage']);
  fireEvent.click(screen.getByText('Hassas bilgiler (kimlik, sağlık)'));
  const health = screen.getByRole('checkbox', {
    name: /Hassas Sağlık Bilgisi Okuma/,
  }) as HTMLInputElement;
  expect(health.checked).toBe(false);
  fireEvent.click(health);
  expect(health.checked).toBe(true);
  fireEvent.click(full);
  fireEvent.click(restricted);
  fireEvent.click(screen.getByText('Hassas bilgiler (kimlik, sağlık)'));
  expect(
    (screen.getByRole('checkbox', { name: /Hassas Sağlık Bilgisi Okuma/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  fireEvent.click(full);
  fireEvent.change(screen.getByLabelText('Ad soyad'), { target: { value: 'Örnek Çalışan' } });
  fireEvent.change(screen.getByLabelText('Giriş e-postası'), {
    target: { value: 'worker@example.invalid' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Onayla ve oluştur' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([path]) => path === '/api/personnel/owner/commands')).toBe(
      true,
    ),
  );
  const request = fetcher.mock.calls.find(([path]) => path === '/api/personnel/owner/grants')?.[1];
  expect(JSON.parse(request?.body as string)).toMatchObject({
    template: FULL_PERSONNEL_TEMPLATE,
    grants: createFullPersonnelGrants(),
  });
});
it('keeps shared customer visibility fixed and saves the edited draft without a reason', async () => {
  const fetcher = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path === '/api/auth/csrf-token') return Response.json({ data: { token: 'csrf' } });
    if (path === '/api/personnel/owner/grants')
      return Response.json({ data: { grantEvidenceToken: 'grant' } });
    if (path === '/api/personnel/owner/commands') return Response.json({ data: {} });
    return new Response(
      JSON.stringify({
        data: {
          personnel: [
            {
              id: 'member',
              user_id: 'user',
              display_name: 'Ayşe',
              login_email: 'ayse@test.test',
              type: 'MEMBER',
              status: 'ACTIVE',
              version: 2,
              grants: [{ permission_code: 'customer.read', scope: 'AGENCY' }],
            },
          ],
          nextCursor: null,
        },
      }),
      { status: 200 },
    );
  });
  vi.stubGlobal('fetch', fetcher);
  render(<PersonnelPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'İzinleri düzenle' }));
  expect(screen.getByText(/bu hesabın açık oturumları kapanır/)).toBeTruthy();
  fireEvent.click(screen.getByText('Müşteri'));
  const customerRead = screen.getByRole('checkbox', {
    name: 'Müşteri Görüntüleme',
  }) as HTMLInputElement;
  expect(customerRead.checked).toBe(true);
  fireEvent.click(screen.getByText('Görüşme ve takip'));
  expect(customerRead.disabled).toBe(true);
  expect(screen.queryByLabelText('Müşteri Görüntüleme kapsamı')).toBeNull();
  expect(screen.getByText(/Çalışan gördüğü poliçelere ödeme girebilir/)).toBeTruthy();
  expect(screen.queryByText('Tahsilat girişini taslağa ekle')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Standart izinleri ekle' }));
  expect(customerRead.checked).toBe(true);
  expect(screen.queryByLabelText(/kapsamı$/)).toBeNull();
  expect(screen.queryByText(/Sorumlu|Atama|Atanan kayıtlar/i)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Vazgeç' }));
  expect(screen.getByText('Tahsilat kapalı')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'İzinleri düzenle' }));
  expect(
    (screen.getByRole('checkbox', { name: 'Müşteri Görüntüleme' }) as HTMLInputElement).disabled,
  ).toBe(true);
  expect(screen.queryByLabelText('Görev Görüntüleme kapsamı')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('Gerekçe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Standart izinleri ekle' }));
  expect(screen.queryByText('Tahsilat girişini taslağa ekle')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'İzinleri kaydet' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'İzinleri kaydet' })).toBeNull());
  const request = fetcher.mock.calls.find(([path]) => path === '/api/personnel/owner/grants')?.[1];
  const edit = fetcher.mock.calls.find(([path]) => path === '/api/personnel/owner/commands')?.[1];
  const command = JSON.parse(request?.body as string);
  expect(command).toMatchObject({ kind: 'permissions', targetId: 'member', expectedVersion: 2 });
  expect(command).not.toHaveProperty('reason');
  expect(
    command.grants.filter((g: { permission_code: string }) =>
      g.permission_code.startsWith('finance.'),
    ),
  ).toEqual([
    { permission_code: 'finance.read', scope: 'UNSCOPED' },
    { permission_code: 'finance.manage', scope: 'UNSCOPED' },
  ]);
  expect(JSON.parse(edit?.body as string)).toEqual({ command, grantEvidenceToken: 'grant' });
});
