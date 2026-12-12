import { useEffect, useEffectEvent } from 'react';

/** Refresh read-only views on return, without polling or resetting local filter inputs. */
export function useRenewalResume(enabled: boolean, revalidate: () => void) {
  const refresh = useEffectEvent(revalidate);
  useEffect(() => {
    const view = document.defaultView;
    if (!enabled || !view) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function resume() {
      // Browsers may dispatch visibilitychange, pageshow and focus together.
      clearTimeout(timer);
      if (document.hidden || !navigator.onLine) return;
      timer = setTimeout(() => {
        if (!document.hidden && navigator.onLine) refresh();
      }, 120);
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) resume();
    }
    document.addEventListener('visibilitychange', resume);
    view.addEventListener('focus', resume);
    view.addEventListener('online', resume);
    view.addEventListener('pageshow', restored);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      view.removeEventListener('focus', resume);
      view.removeEventListener('online', resume);
      view.removeEventListener('pageshow', restored);
    };
  }, [enabled]);
}
