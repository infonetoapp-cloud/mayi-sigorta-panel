import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RenewalInteractionsSection } from '../src/app/pages/today-work/RenewalInteractionsSection';
import { invalidateCsrfToken } from '../src/app/csrf';
import { MemoryRouter } from 'react-router';
import TodayWorkPage from '../src/app/pages/today-work/TodayWorkPage';
import { openWorkspaceSection } from './support/workspace-disclosures';
import type { TodayTaskDto, TodayTasksResponseData } from '../src/shared/types';
import { linkedInteractionNoteId } from '../src/shared/renewal-interaction';
import {
  localOccurrence,
  canonicalOccurrence,
  type InteractionHistory,
} from '../src/app/pages/today-work/interaction-model';
const empty: InteractionHistory = {
  interactions: [],
  lastContactAt: null,
  lastAttemptAt: null,
  customerType: 'INDIVIDUAL',
  companyContacts: [],
};
const response = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify(
      status < 400
        ? { success: true, data }
        : { success: false, error: { code: 'FORBIDDEN', message: 'unsafe SQL diagnostic' } },
    ),
    { status },
  );
beforeEach(() => invalidateCsrfToken());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function fixture(
  override?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined,
  initial: InteractionHistory = empty,
) {
  let current: InteractionHistory = initial;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const custom = override?.(url, init);
    if (custom) return custom;
    if (url.endsWith('csrf-token')) return response({ token: 'csrf' });
    if (!init?.method && url !== '/api/renewals/r/interactions') return response(empty);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      const row = {
        id: 'saved',
        outcome: body.outcome,
        channel: body.channel,
        occurred_at: body.occurredAt,
        note: body.outcome === 'NOTE' ? body.note : null,
        company_contact_id: body.companyContactId,
        author_name: 'Kayıt Yazarı',
      };
      const linked =
        body.outcome !== 'NOTE' && body.note
          ? [
              {
                ...row,
                id: linkedInteractionNoteId(row.id),
                note: body.note,
                outcome: 'NOTE',
                channel: 'OTHER',
              },
            ]
          : [];
      current = { ...current, interactions: [row, ...linked] };
      return response(
        {
          interactionId: 'saved',
          renewalId: 'r',
          outcome: body.outcome,
          occurredAt: body.occurredAt,
          ...(body.followup && {
            followup: {
              renewalId: 'r',
              completedTaskId: body.followup.taskId,
              completedTaskVersion: body.followup.expectedTaskVersion + 1,
              replacementTaskId: 'replacement',
              replacementTaskVersion: 1,
              renewalVersion: body.followup.expectedRenewalVersion,
              replacementDueAt: body.followup.replacementDueAt,
              completedAt: '2026-10-18T09:00:00.000Z',
            },
          }),
        },
        201,
      );
    }
    return response(current);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
function mount(id = 'r', risk = vi.fn()) {
  return render(<RenewalInteractionsSection renewalId={id} onRiskChange={risk} />);
}
it('opens the form from bundled history without an extra request and still refreshes on demand', async () => {
  const fetcher = fixture();
  render(
    <RenewalInteractionsSection renewalId="r" onRiskChange={vi.fn()} initialHistory={empty} />,
  );
  const add = screen.getByRole('button', { name: 'İletişim kaydı ekle' });
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(add);
  expect(screen.getByRole('region', { name: 'İletişim kaydı ekle' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Vazgeç' }));
  fireEvent.click(screen.getByRole('button', { name: 'İletişim geçmişini yenile' }));
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith('/api/renewals/r/interactions', expect.anything()),
  );
});
it('refreshes a colleague’s history without submitting the open draft or implying a conflict', async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  render(
    <RenewalInteractionsSection
      renewalId="r"
      inlineForm
      onRiskChange={vi.fn()}
      initialHistory={empty}
    />,
  );
  const draft = await screen.findByLabelText(/^Not(?: |$)/);
  fireEvent.change(draft, { target: { value: 'Henüz kaydedilmedi' } });
  fireEvent.click(screen.getByRole('button', { name: 'İletişim geçmişini yenile' }));
  expect(screen.getByText('İletişim geçmişi yenileniyor…')).toBeTruthy();
  expect(screen.queryByText(/Kaydediliyor|Kaydedilirken/)).toBeNull();
  finish(
    new Response(
      JSON.stringify({
        success: true,
        data: {
          ...empty,
          interactions: [
            {
              id: 'fresh-note',
              outcome: 'NOTE',
              channel: 'OTHER',
              note: 'Arama tamamlandı',
              author_name: 'Ayşe',
            },
          ],
        },
      }),
    ),
  );
  await screen.findByText('Arama tamamlandı');
  expect(screen.queryByText(/Bu kayıt az önce değişti/)).toBeNull();
  expect((draft as HTMLTextAreaElement).value).toBe('Henüz kaydedilmedi');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
const outcomeLabel: Record<string, string> = {
  NOTE: 'Yalnız not',
  CONTACT_CONFIRMED: 'Görüşüldü',
  ATTEMPT_NO_RESPONSE: 'Ulaşılamadı',
};
async function draft(outcome = 'NOTE', channel = 'OTHER') {
  // With an open follow-up the call form is already open; otherwise it opens with one click.
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'İletişim kaydı ekle' }) ??
        screen.queryByRole('radiogroup', { name: 'Görüşme sonucu' }),
    ).toBeTruthy(),
  );
  const add = screen.queryByRole('button', { name: 'İletişim kaydı ekle' });
  if (add) fireEvent.click(add);
  fireEvent.click(screen.getByRole('radio', { name: outcomeLabel[outcome]! }));
  if (outcome !== 'NOTE')
    fireEvent.change(screen.getByLabelText('İletişim kanalı'), { target: { value: channel } });
  fireEvent.change(screen.getByLabelText('Gerçekleşme zamanı (İstanbul)'), {
    target: { value: '2026-10-18T00:30:00' },
  });
  if (outcome === 'NOTE')
    fireEvent.change(screen.getByLabelText('Not'), { target: { value: 'Taslak not' } });
}
it('converts explicit Istanbul local occurrence to canonical UTC without inferring invalid dates', () => {
  expect(canonicalOccurrence('2026-10-18T00:30:00')).toBe('2026-10-17T21:30:00.000Z');
  expect(localOccurrence('2026-10-17T21:30:00.000Z')).toBe('2026-10-18T00:30:00');
  expect(canonicalOccurrence('2026-02-30T00:00:00')).toBeNull();
});
it('reads history without loading quotes or personnel and preserves missing historical metadata honestly', async () => {
  const f = fixture((url) =>
    url.endsWith('/interactions')
      ? response({
          ...empty,
          interactions: [
            {
              id: 'old',
              outcome: 'WHATSAPP_OPENED',
              channel: 'WHATSAPP',
              occurred_at: null,
              author_name: null,
              note: 'Geçmiş not',
            },
          ],
        })
      : undefined,
  );
  mount();
  await screen.findByText('Geçmiş not');
  expect(screen.getByText('Kaydeden: Çalışan adı mevcut değil')).toBeTruthy();
  expect(screen.getAllByText('Tarih bilgisi bulunmuyor').length).toBeGreaterThan(0);
  expect(f.mock.calls.map(([url]) => url)).toEqual(['/api/renewals/r/interactions']);
  expect(screen.getByText(/WhatsApp açıldı; gerçek temas değildir/)).toBeTruthy();
});
it('shows the historical contact on the matching conversation row, separately from its author', async () => {
  const occurred = '2026-10-17T21:30:00.000Z';
  fixture(undefined, {
    ...empty,
    customerType: 'COMPANY',
    companyContacts: [
      { id: 'primary', displayName: 'Güncel Ana İrtibat', role: null, isPrimary: true },
    ],
    interactions: [
      {
        id: 'conversation',
        outcome: 'CONTACT_CONFIRMED',
        channel: 'PHONE',
        occurred_at: occurred,
        company_contact_id: 'previous',
        company_contact_name: 'Önceki İrtibat',
        author_name: 'Kayıt Yazarı',
      },
      {
        id: linkedInteractionNoteId('conversation'),
        outcome: 'NOTE',
        channel: 'OTHER',
        occurred_at: occurred,
        company_contact_id: 'previous',
        company_contact_name: 'Önceki İrtibat',
        note: 'Görüşmeye bağlı not',
      },
      {
        id: 'other',
        outcome: 'NOTE',
        channel: 'OTHER',
        occurred_at: occurred,
        note: 'İrtibatsız kayıt',
      },
    ],
  });
  mount();
  const name = await screen.findByText('Önceki İrtibat', { exact: true });
  const row = name.closest('li');
  expect(row).toBeTruthy();
  expect(within(row!).getByText('Görüşmeye bağlı not')).toBeTruthy();
  expect(within(row!).getByText('Kaydeden: Kayıt Yazarı')).toBeTruthy();
  expect(within(row!).queryByText('İrtibatsız kayıt')).toBeNull();
  expect(screen.queryByText('Güncel Ana İrtibat')).toBeNull();
});
it('creates a note with OTHER/null contact, no invented CAS, then verifies authorized readback', async () => {
  const f = fixture();
  const risk = vi.fn();
  mount('r', risk);
  await draft();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Görüşme kaydedildi.');
  await waitFor(() => expect(risk).toHaveBeenLastCalledWith('clean'));
  const request = f.mock.calls.find(([, i]) => i?.method === 'POST')!;
  expect(JSON.parse(String(request[1]!.body))).toEqual({
    outcome: 'NOTE',
    channel: 'OTHER',
    occurredAt: '2026-10-17T21:30:00.000Z',
    companyContactId: null,
    note: 'Taslak not',
  });
  expect(f.mock.calls.filter(([u, i]) => u.endsWith('/interactions') && !i?.method)).toHaveLength(
    2,
  );
});
it('checks the attached note without reposting', async () => {
  const note = 'Bağlı not';
  let wrote = false;
  let missing = true;
  const f = fixture((url, init) => {
    if (init?.method === 'POST') wrote = true;
    if (url.endsWith('/interactions') && !init?.method && wrote && missing)
      return response({
        ...empty,
        interactions: [
          {
            id: 'saved',
            channel: 'PHONE',
            outcome: 'ATTEMPT_NO_RESPONSE',
            occurred_at: '2026-10-17T21:30:00.000Z',
            note: null,
          },
        ],
      });
    return undefined;
  });
  render(<RenewalInteractionsSection renewalId="r" onRiskChange={vi.fn()} />);
  await draft('ATTEMPT_NO_RESPONSE', 'PHONE');
  fireEvent.change(screen.getByLabelText('Not (isteğe bağlı)'), { target: { value: note } });
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  const retry = await screen.findByRole('button', {
    name: 'Geçmişi yenile',
  });
  missing = false;
  fireEvent.click(retry);
  await screen.findByText(note);
  expect(f.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});
it.each([
  ['CONTACT_CONFIRMED', 'PHONE'],
  ['ATTEMPT_NO_RESPONSE', 'EMAIL'],
  ['ATTEMPT_NO_RESPONSE', 'WHATSAPP'],
])('records %s via %s without note text or a WhatsApp-open action', async (outcome, channel) => {
  const f = fixture();
  mount();
  await draft(outcome, channel);
  expect(screen.queryByRole('option', { name: 'WhatsApp açıldı' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Görüşme kaydedildi.');
  const sent = JSON.parse(String(f.mock.calls.find(([, i]) => i?.method === 'POST')![1]!.body));
  expect(sent).toMatchObject({ outcome, channel, note: null, companyContactId: null });
  expect(f.mock.calls.some(([u]) => u.includes('whatsapp'))).toBe(false);
});
it('records a reached customer from the explicit choice alone, without an extra confirmation box', async () => {
  const f = fixture();
  mount();
  await draft('CONTACT_CONFIRMED', 'PHONE');
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Görüşme kaydedildi.');
  const post = f.mock.calls.find(([, i]) => i?.method === 'POST')!;
  expect(JSON.parse(String(post[1]!.body)).outcome).toBe('CONTACT_CONFIRMED');
});
it('requires an explicit active selection when the company has no primary contact', async () => {
  const f = fixture(undefined, {
    ...empty,
    customerType: 'COMPANY',
    companyContacts: [{ id: 'contact', displayName: 'Yetkili Kişi', role: 'Finans' }],
  });
  mount();
  await draft();
  expect((screen.getByLabelText('İrtibat kişisi') as unknown as HTMLSelectElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByRole('alert');
  expect(f.mock.calls.some(([, i]) => i?.method)).toBe(false);
  fireEvent.change(screen.getByLabelText('İrtibat kişisi'), { target: { value: 'contact' } });
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Görüşme kaydedildi.');
  expect(
    JSON.parse(String(f.mock.calls.find(([, i]) => i?.method)![1]!.body)).companyContactId,
  ).toBe('contact');
});
it.each(['primary', 'other'])(
  'opens with the primary contact and saves an explicit %s choice',
  async (choice) => {
    const f = fixture(undefined, {
      ...empty,
      customerType: 'COMPANY',
      companyContacts: [
        { id: 'other', displayName: 'Örnek Temsilci', role: 'Finans', isPrimary: false },
        { id: 'primary', displayName: 'Deneme İrtibat', role: 'Poliçe', isPrimary: true },
      ],
    });
    mount();
    await draft();
    const contact = screen.getByLabelText('İrtibat kişisi') as unknown as HTMLSelectElement;
    expect(contact.value).toBe('primary');
    expect(contact.selectedOptions[0]?.textContent).toContain('Ana irtibat');
    if (choice === 'other') fireEvent.change(contact, { target: { value: choice } });
    expect(contact.value).toBe(choice);
    fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
    await screen.findByText('Görüşme kaydedildi.');
    expect(
      JSON.parse(String(f.mock.calls.find(([, i]) => i?.method === 'POST')![1]!.body))
        .companyContactId,
    ).toBe(choice);
    fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydı ekle' }));
    expect((screen.getByLabelText('İrtibat kişisi') as unknown as HTMLSelectElement).value).toBe(
      'primary',
    );
  },
);
it.each([503, 429])(
  'prevents double submit and permits only exact timestamp/body/key retry after %i',
  async (status) => {
    let writes = 0;
    const f = fixture((_u, i) =>
      i?.method === 'POST' && ++writes === 1 ? response(null, status) : undefined,
    );
    mount();
    await draft();
    const form = screen.getByRole('form', { name: 'Yeni iletişim kaydı' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByRole('button', { name: 'Yeniden dene' });
    expect(writes).toBe(1);
    expect(
      screen.getByRole('button', { name: 'İletişim kaydını kaydet' }).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Yeniden dene' }));
    await screen.findByText('Görüşme kaydedildi.');
    const attempts = f.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(attempts).toHaveLength(2);
    expect(attempts[0]![0] === attempts[1]![0]).toBe(true);
    expect(attempts[0]![1]!.body === attempts[1]![1]!.body).toBe(true);
    expect(
      JSON.stringify(attempts[0]![1]!.headers) === JSON.stringify(attempts[1]![1]!.headers),
    ).toBe(true);
  },
);
it('retries GET only when a successful write has failed authorized readback', async () => {
  let reads = 0;
  const f = fixture((url, i) =>
    url.endsWith('/interactions') && !i?.method && ++reads === 2 ? response(null, 503) : undefined,
  );
  mount();
  await draft();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Geçmişi yenile' }));
  await screen.findByText('Görüşme kaydedildi.');
  expect(f.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(1);
});
it.each(['id', 'note'])(
  'does not confirm a successful GET without matching %s proof and retries GET only',
  async (field) => {
    let reads = 0;
    const f = fixture((url, i) =>
      url.endsWith('/interactions') && !i?.method && ++reads === 2
        ? response({
            ...empty,
            interactions: [
              {
                id: field === 'id' ? 'unrelated' : 'saved',
                outcome: 'NOTE',
                channel: 'OTHER',
                occurred_at: '2026-10-17T21:30:00.000Z',
                note: field === 'note' ? 'Different' : 'Taslak not',
                company_contact_id: null,
                author_name: null,
              },
            ],
          })
        : undefined,
    );
    mount();
    await draft();
    fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
    const retry = await screen.findByRole('button', {
      name: 'Geçmişi yenile',
    });
    expect(screen.queryByText('Görüşme kaydedildi.')).toBeNull();
    fireEvent.click(retry);
    await screen.findByText('Görüşme kaydedildi.');
    expect(f.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(1);
  },
);
it('preserves a conflicting draft, refreshes authorized history and lets the user save again with a new key', async () => {
  let writes = 0;
  const f = fixture((_u, i) =>
    i?.method === 'POST' && ++writes === 1 ? response(null, 409) : undefined,
  );
  mount();
  await draft();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Güncel hâlini göster' }));
  await screen.findByText(/Bu kayıt az önce değişti. Güncel hâlini gösteriyoruz/);
  expect((screen.getByLabelText('Not') as HTMLTextAreaElement).value).toBe('Taslak not');
  expect(writes).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Görüşme kaydedildi.');
  const attempts = f.mock.calls.filter(([, i]) => i?.method);
  expect(attempts[0]![1]!.body === attempts[1]![1]!.body).toBe(true);
  expect(
    JSON.stringify(attempts[0]![1]!.headers) === JSON.stringify(attempts[1]![1]!.headers),
  ).toBe(false);
});
it('names who closed the follow-up and when, keeping the typed note', async () => {
  fixture((_u, i) =>
    i?.method === 'POST'
      ? new Response(
          JSON.stringify({
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'Bu takip zaten tamamlandı.',
              closedTask: {
                closedAt: '2026-10-18T09:30:00.000Z',
                closedBy: 'Ayşe Kaya',
                self: false,
              },
            },
          }),
          { status: 409 },
        )
      : undefined,
  );
  mount();
  await draft();
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText(/Bu takip zaten tamamlandı: Ayşe Kaya, .*12:30.*Görüşme notunuz duruyor/);
  expect((screen.getByLabelText('Not') as HTMLTextAreaElement).value).toBe('Taslak not');
});
it('does not replace a company contact removed by the authorized conflict refresh', async () => {
  let conflict = false;
  const company = {
    ...empty,
    customerType: 'COMPANY' as const,
    companyContacts: [{ id: 'old', displayName: 'Eski Yetkili', role: null }],
  };
  const f = fixture((u, i) => {
    if (i?.method) {
      conflict = true;
      return response(null, 409);
    }
    if (u.endsWith('/interactions') && conflict)
      return response({
        ...company,
        companyContacts: [{ id: 'new', displayName: 'Yeni Yetkili', role: null, isPrimary: true }],
      });
    return undefined;
  }, company);
  mount();
  await draft();
  fireEvent.change(screen.getByLabelText('İrtibat kişisi'), { target: { value: 'old' } });
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Güncel hâlini göster' }));
  await screen.findByText(/Bu kayıt az önce değişti. Güncel hâlini gösteriyoruz/);
  expect((screen.getByLabelText('İrtibat kişisi') as unknown as HTMLSelectElement).value).toBe(
    'old',
  );
  fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
  await screen.findByText('Aktif bir irtibat kişisi seçin.');
  expect(f.mock.calls.filter(([, i]) => i?.method)).toHaveLength(1);
});
it.each([403, 404])(
  'hides denied history/contact fields while preserving the draft for authorized recovery after %i',
  async (status) => {
    let writes = 0;
    const f = fixture((_u, i) =>
      i?.method && ++writes === 1 ? response(null, status) : undefined,
    );
    mount();
    await draft();
    fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Not')).toBeNull();
    expect(document.body.textContent).not.toContain('unsafe SQL');
    fireEvent.click(screen.getByRole('button', { name: 'Güncel hâlini göster' }));
    await screen.findByLabelText('Not');
    expect((screen.getByLabelText('Not') as HTMLTextAreaElement).value).toBe('Taslak not');
    expect(f.mock.calls.filter(([, i]) => i?.method)).toHaveLength(1);
  },
);
it('denies interaction access separately without touching quotes or the personnel directory', async () => {
  const f = fixture((url) => (url.endsWith('/interactions') ? response(null, 403) : undefined));
  mount();
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'İletişim kaydı ekle' })).toBeNull();
  expect(f.mock.calls.map(([u]) => u)).toEqual(['/api/renewals/r/interactions']);
});
it.each(['initial401', 'csrf401', 'write401', 'readback401'])(
  'ignores late %s after switching interaction context',
  async (stage) => {
    let release!: (r: Response) => void;
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let waiting = false,
      writes = 0;
    const ended = vi.fn();
    document.addEventListener('mayi-session-ended', ended);
    try {
      fixture((u, i) => {
        if (i?.method === 'POST') writes++;
        if (
          (stage === 'initial401' && u === '/api/renewals/r/interactions') ||
          (stage === 'csrf401' && u.endsWith('csrf-token')) ||
          (stage === 'write401' && i?.method === 'POST') ||
          (stage === 'readback401' && u === '/api/renewals/r/interactions' && !i?.method && writes)
        ) {
          waiting = true;
          return deferred;
        }
        return undefined;
      });
      const view = mount();
      if (stage !== 'initial401') {
        await draft();
        fireEvent.click(screen.getByRole('button', { name: 'İletişim kaydını kaydet' }));
      }
      await waitFor(() => expect(waiting).toBe(true));
      view.rerender(<RenewalInteractionsSection key="b" renewalId="b" onRiskChange={() => {}} />);
      await screen.findByRole('button', { name: 'İletişim kaydı ekle' });
      await act(async () => release(response(null, 401)));
      expect(ended).not.toHaveBeenCalled();
      expect(screen.queryByText('Taslak not')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      document.removeEventListener('mayi-session-ended', ended);
    }
  },
);
const queueTask = (id: string): TodayTaskDto => ({
  // Queue DTOs are the sole modern entry authority; endpoint authority is still checked independently.
  taskId: id,
  renewalId: id === 'a' ? 'r' : 'other',
  customerId: 'c',
  customerDisplayName: 'Kuyruk ' + id,
  customerEmail: null,
  customerPhone: null,
  policyId: null,
  policyNumber: null,
  policyEndDate: null,
  title: 'Takip',
  dueAt: '2026-10-17T21:30:00.000Z',
  assigneeMembershipId: 'member',
  taskVersion: 1,
  renewalAssigneeMembershipId: 'member',
  renewalState: 'CONTACT_PENDING',
  renewalVersion: 1,
  bucket: 'OVERDUE',
  isUnassigned: false,
});
const queue: TodayTasksResponseData = {
  items: [queueTask('a'), queueTask('b')],
  unassignedItems: [],
  hasMore: false,
  nextCursor: null,
  unassignedHasMore: false,
  unassignedNextCursor: null,
  canSeeUnassigned: true,
  canSeeReassignment: true,
  canAssign: true,
  timezone: 'Europe/Istanbul',
  now: '2026-10-18T00:00:00.000Z',
  todayLocalDate: '2026-10-18',
};
it('keeps the existing task when the next quick call would fall after expiry', async () => {
  fixture((url) =>
    url.startsWith('/api/tasks/today')
      ? response({ ...queue, items: [{ ...queueTask('a'), policyEndDate: '2020-01-02' }] })
      : undefined,
  );
  render(
    <MemoryRouter>
      <TodayWorkPage owner />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Kuyruk a/ }));
  await draft('ATTEMPT_NO_RESPONSE', 'PHONE');
  expect(screen.queryByRole('button', { name: /Yarın/ })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Tarih değişmesin' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect((screen.getByLabelText('Tarih ve saat (İstanbul)') as HTMLInputElement).value).toBe('');
});

it.each([true, false])(
  'saves the result and note with a single request, follow-up selected: %s',
  async (planned) => {
    const note = 'Bir sonraki görüşmede poliçe kapsamı konuşulacak.';
    const end = '2099-10-19T08:00:00.000Z';
    let replaced = false;
    const f = fixture((url, init) => {
      if (url.startsWith('/api/tasks/today'))
        return response(
          replaced ? { ...queue, items: [{ ...queueTask('b'), dueAt: end }] } : queue,
        );
      if (url === '/api/renewals/r/operation-context')
        return response({
          renewalId: 'r',
          taskId: 'a',
          taskVersion: 1,
          renewalVersion: 1,
          dueAt: queueTask('a').dueAt,
        });
      if (url === '/api/renewals/r/interactions' && init?.method === 'POST')
        replaced = !!JSON.parse(String(init.body)).followup;
      return undefined;
    });
    render(
      <MemoryRouter>
        <TodayWorkPage owner />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Kuyruk a/ }));
    await draft('ATTEMPT_NO_RESPONSE', 'PHONE');
    fireEvent.change(screen.getByLabelText('Not (isteğe bağlı)'), { target: { value: note } });
    const save = screen.getByRole('button', { name: 'Kaydet' });
    const posts = () => f.mock.calls.filter(([, init]) => init?.method === 'POST');
    // A reached/unreached call proposes the next call; the time stays visible and editable.
    expect(screen.getByRole('button', { name: /Yarın/ }).getAttribute('aria-pressed')).toBe('true');
    const time = screen.getByLabelText('Tarih ve saat (İstanbul)');
    fireEvent.change(time, { target: { value: '2000-01-01T10:00' } });
    fireEvent.click(save);
    await screen.findByText('Sonraki arama için ileri bir tarih ve saat seçin.');
    expect(posts()).toHaveLength(0);
    fireEvent.change(time, { target: { value: '2099-10-19T11:00' } });
    if (!planned) {
      fireEvent.click(screen.getByRole('button', { name: 'Tarih değişmesin' }));
      expect(screen.queryByLabelText('Tarih ve saat (İstanbul)')).toBeNull();
    }
    fireEvent.click(save);
    if (planned) {
      await screen.findByText(/Görüşme kaydedildi. Sonraki arama:/);
      expect(screen.queryByRole('button', { name: 'Takibi tamamla ve planla' })).toBeNull();
    } else {
      const history = await screen.findByRole('list', { name: 'İletişim geçmişi' });
      expect(within(history).getAllByRole('listitem')).toHaveLength(1);
      expect(within(history).getByText(note)).toBeTruthy();
    }
    expect(posts().map(([url]) => url)).toEqual(['/api/renewals/r/interactions']);
    const payload = JSON.parse(String(posts()[0]![1]!.body));
    expect(payload).toMatchObject({ outcome: 'ATTEMPT_NO_RESPONSE', note });
    expect(payload.followup).toEqual(
      planned
        ? {
            taskId: 'a',
            expectedRenewalVersion: 1,
            expectedTaskVersion: 1,
            replacementDueAt: end,
          }
        : undefined,
    );
  },
);
it('guards dirty navigation, retains submitted interaction attempts and ignores POST401 after unmount', async () => {
  let release!: (r: Response) => void;
  const deferred = new Promise<Response>((resolve) => {
    release = resolve;
  });
  let posted = false;
  const ended = vi.fn();
  document.addEventListener('mayi-session-ended', ended);
  try {
    fixture((u, i) => {
      if (u.startsWith('/api/tasks/today')) return response(queue);
      if (i?.method === 'POST') {
        posted = true;
        return deferred;
      }
      return undefined;
    });
    const mounted = render(
      <MemoryRouter>
        <TodayWorkPage owner />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Kuyruk a/ }));
    openWorkspaceSection('Görüşme sonrası');
    await draft();
    fireEvent.click(screen.getByRole('button', { name: /Kuyruk b/ }));
    await screen.findByText('Kaydedilmemiş değişiklik var');
    expect((screen.getByLabelText('Not') as HTMLTextAreaElement).value).toBe('Taslak not');
    fireEvent.click(screen.getByRole('button', { name: 'Bu ekranda kal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
    await waitFor(() => expect(posted).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Kuyruk b/ }));
    expect(
      screen.getByText(
        'Son kaydın sonucu henüz belli değil. Listeye dönmeden önce ilgili bölümde kontrol edin.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Kaydetmeden ayrıl' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Seçili görev özeti' })).getByRole('heading', {
        name: 'Kuyruk a',
      }),
    ).toBeTruthy();
    expect((screen.getByLabelText('Not') as HTMLTextAreaElement).value).toBe('Taslak not');
    fireEvent.click(screen.getByRole('button', { name: 'Görev listesine dön' }));
    expect(screen.getByRole('region', { name: 'Yenileme iletişim geçmişi ve kaydı' })).toBeTruthy();
    mounted.unmount();
    await act(async () => release(response(null, 401)));
    expect(ended).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('mayi-session-ended', ended);
  }
});
