import { useLayoutEffect, useEffectEvent } from 'react';
import { istanbulDay, shiftDeadlineDay } from './renewal-deadline';

/** Refresh read-only views on return, without polling or resetting local filter inputs. */
export function useRenewalResume(enabled: boolean, revalidate: () => void) {
  const refresh = useEffectEvent(revalidate);
  useLayoutEffect(() => {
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
    // A visible list may stay open across the start of a new renewal window.
    function refreshAtMidnight(): ReturnType<typeof setTimeout> {
      const tomorrow = shiftDeadlineDay(istanbulDay(), 1);
      const midnight = Date.parse(tomorrow + 'T00:00:00+03:00');
      return setTimeout(
        () => {
          resume();
          nextDay = refreshAtMidnight();
        },
        Math.max(1000, midnight - Date.now() + 1000),
      );
    }
    let nextDay = refreshAtMidnight();
    function restored(event: PageTransitionEvent) {
      if (event.persisted) resume();
    }
    document.addEventListener('visibilitychange', resume);
    view.addEventListener('focus', resume);
    view.addEventListener('online', resume);
    view.addEventListener('pageshow', restored);
    return () => {
      clearTimeout(timer);
      clearTimeout(nextDay);
      document.removeEventListener('visibilitychange', resume);
      view.removeEventListener('focus', resume);
      view.removeEventListener('online', resume);
      view.removeEventListener('pageshow', restored);
    };
  }, [enabled]);
}
