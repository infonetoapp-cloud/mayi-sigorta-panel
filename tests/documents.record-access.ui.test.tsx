import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccessProvider } from '../src/app/access';
import { RecordDocuments } from '../src/app/components/RecordDocuments';
const reader = ['document.read'];
const uploader = [...reader, 'document.upload'];
function draw(
  permissions: string[] | null,
  enabled = true,
  ownerType: 'CUSTOMER' | 'POLICY' | 'QUOTE' = 'CUSTOMER',
  readOnly = false,
) {
  return (
    <AccessProvider
      owner={false}
      activeSession
      documentsEnabled={enabled}
      permissions={permissions}
    >
      <RecordDocuments ownerType={ownerType} ownerId="a" label="Örnek" readOnly={readOnly} />
    </AccessProvider>
  );
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, data: { documents: [], nextCursor: null } })),
    ),
  );
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  vi.unstubAllGlobals();
});
it('keeps unapproved and unauthorized documents hidden without any list request', () => {
  const v = render(draw(reader, false));
  expect(screen.queryByText('Belgeler')).toBeNull();
  for (const codes of [null, [], ['document.upload']]) {
    v.rerender(draw(codes));
    expect(screen.queryByText('Belgeler')).toBeNull();
  }
  expect(fetch).not.toHaveBeenCalled();
});
it.each(['CUSTOMER', 'POLICY', 'QUOTE'] as const)(
  'loads only the selected %s when requested and hides upload for readers',
  async (kind) => {
    const v = render(draw(reader, true, kind));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Belgeler'));
    await screen.findByText('Bu kayıtta görünür belge yok.');
    const params = new URL(vi.mocked(fetch).mock.calls[0]![0].toString(), 'https://example.invalid')
      .searchParams;
    expect(params.get('ownerType')).toBe(kind);
    expect(params.get('ownerId')).toBe('a');
    expect(screen.queryByLabelText('Dosya')).toBeNull();
    v.rerender(draw([], true, kind));
    expect(screen.queryByRole('dialog')).toBeNull();
  },
);
it('separates upload from sensitive classification and read-only records', async () => {
  const v = render(draw(uploader));
  fireEvent.click(screen.getByText('Belgeler'));
  await screen.findByLabelText('Dosya');
  expect(screen.queryByRole('option', { name: 'Kimlik' })).toBeNull();
  expect(screen.queryByRole('option', { name: 'Sağlık' })).toBeNull();
  v.rerender(draw([...uploader, 'sensitive.identity.read', 'sensitive.identity.write']));
  fireEvent.click(screen.getByText('Belgeler'));
  await screen.findByRole('option', { name: 'Kimlik' });
  expect(screen.queryByRole('option', { name: 'Sağlık' })).toBeNull();
  v.rerender(draw(uploader, true, 'POLICY', true));
  fireEvent.click(screen.getByText('Belgeler'));
  await screen.findByText('Bu kayıtta görünür belge yok.');
  expect(screen.queryByLabelText('Dosya')).toBeNull();
});
