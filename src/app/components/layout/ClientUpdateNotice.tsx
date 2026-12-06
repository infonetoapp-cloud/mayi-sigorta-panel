import { useEffect, useState } from 'react';
import { CLIENT_VERSION_PATH } from '../../../shared/constants';
import { Button } from '../ui/button';

const entryPath = /^\/assets\/[^/]+\.js$/;
const checkIntervalMs = 2 * 60_000;

export function ClientUpdateNotice() {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    const currentEntry = document.querySelector('script[type="module"][src]')?.getAttribute('src');
    if (!currentEntry || !entryPath.test(currentEntry) || updateAvailable) return;

    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (checking || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const response = await fetch(CLIENT_VERSION_PATH, {
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal,
        });
        if (!response.ok) return;
        const version = (await response.json()) as { entry?: unknown } | null;
        const entry = version?.entry;
        if (
          !controller.signal.aborted &&
          typeof entry === 'string' &&
          entryPath.test(entry) &&
          entry !== currentEntry
        ) {
          setUpdateAvailable(true);
        }
      } catch {
        // Offline or unavailable. The next visibility or interval check can retry.
      } finally {
        checking = false;
      }
    }

    void check();
    const interval = setInterval(check, checkIntervalMs);
    const view = document.defaultView;
    view?.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      controller.abort();
      clearInterval(interval);
      view?.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [updateAvailable]);

  if (!updateAvailable) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-accent px-4 py-2">
      <p role="status" className="m-0 text-sm text-foreground">
        Panel güncellendi. İşinizi bitirdikten sonra sayfayı yenileyin.
      </p>
      <Button variant="outline" size="sm" onClick={() => location.reload()}>
        Sayfayı yenile
      </Button>
    </div>
  );
}
