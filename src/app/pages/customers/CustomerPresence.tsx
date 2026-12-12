import { useEffect, useState } from 'react';
import { UsersRound } from 'lucide-react';
import { z } from 'zod';
import { usePresenceEnabled } from '../../access';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';

const viewers = z.object({
  success: z.literal(true),
  data: z.object({ viewers: z.array(z.string()) }),
});

async function send(
  customerId: string,
  view: string,
  action: 'watch' | 'leave',
  token: string,
  signal?: AbortSignal,
) {
  const response = await fetch('/api/customers/' + encodeURIComponent(customerId) + '/presence', {
    method: 'POST',
    signal,
    keepalive: action === 'leave',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
    body: JSON.stringify({ action, view }),
  });
  if (response.status === 403) invalidateCsrfToken();
  if (!response.ok || action === 'leave') return [];
  return viewers.parse(await response.json()).data.viewers;
}

// Only a visible customer workspace participates. No viewer response can gate a user action.
export function CustomerActivity({ customerId }: { customerId: string }) {
  const enabled = usePresenceEnabled();
  const [snapshot, setSnapshot] = useState<{ customerId: string; names: string[] }>();
  useEffect(() => {
    if (!enabled || !customerId) return;
    let view: string | undefined;
    let token: string | undefined;
    let reader: AbortController | undefined;
    function leave() {
      reader?.abort();
      reader = undefined;
      // Begin the keepalive request synchronously while the document can still send it.
      if (view && token) void send(customerId, view, 'leave', token).catch(() => {});
      token = undefined;
      view = undefined;
    }
    async function refresh() {
      if (document.hidden || reader) return;
      view ??= crypto.randomUUID();
      const controller = new AbortController();
      reader = controller;
      const timeout = setTimeout(() => controller.abort(), 7500);
      try {
        const csrf = await getCsrfToken(controller.signal);
        if (reader !== controller || !view) return;
        token = csrf;
        const names = await send(customerId, view, 'watch', csrf, controller.signal);
        if (reader === controller) setSnapshot({ customerId, names });
      } catch {
        if (reader === controller) setSnapshot(undefined);
      } finally {
        clearTimeout(timeout);
        if (reader === controller) reader = undefined;
      }
    }
    function visibility() {
      if (document.hidden) {
        leave();
        setSnapshot(undefined);
      } else void refresh();
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 10000);
    document.addEventListener('visibilitychange', visibility);
    addEventListener('pagehide', leave);
    addEventListener('pageshow', visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      removeEventListener('pagehide', leave);
      removeEventListener('pageshow', visibility);
      leave();
    };
  }, [customerId, enabled]);
  const names = snapshot?.customerId === customerId ? snapshot.names : [];
  if (!enabled || !names.length) return null;
  const who = new Intl.ListFormat('tr', { type: 'conjunction' }).format(names);
  return (
    <div className="customer-viewers" role="status">
      <UsersRound size={17} aria-hidden="true" />
      <span>
        <strong>{who}</strong> şu an bu müşteriyi görüntülüyor.
      </span>
    </div>
  );
}
