import { useEffect, useRef, type MouseEvent } from 'react';
import { useLocation } from 'react-router';
import { useWorkNavigation } from '../../pages/today-work/work-navigation';
import { restoreWorkspaceOffset, scrollWorkspace, workspaceScrollTop } from './workspace-scroll';

/** Restore the original list position after its current authorized page is rendered. */
export function useListReturn(
  ready: boolean,
  requestIdentity?: string,
  returnTarget?: string,
  returnPositionKey?: string,
  keepRowOnChange = false,
) {
  const location = useLocation();
  const positions = useWorkNavigation()?.listPositions;
  const listUrl = location.pathname + location.search;
  const identity = requestIdentity ?? listUrl;
  const from: unknown = returnPositionKey ?? location.state?.listPositionKey;
  const queuePanelOpen = location.state?.followupQueueOpen === true;
  const position =
    positions?.get(location.key) ?? (typeof from === 'string' ? positions?.get(from) : undefined);
  const restored = useRef<string>(undefined);
  const page = useRef<HTMLDivElement>(null);
  const tableRegion = useRef<HTMLDivElement>(null);
  const advanced = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const saved = position?.url === identity ? position : undefined;
    const target = saved?.target ?? returnTarget;
    if (!ready || !target || restored.current === location.key) return;
    const frame = requestAnimationFrame(() => {
      restored.current = location.key;
      if (advanced.current && saved) advanced.current.open = saved.advancedOpen;
      const region = tableRegion.current;
      const records = Array.from(
        (page.current ?? region)?.querySelectorAll<HTMLElement>('[data-list-return-target]') ?? [],
      );
      // A corrected last row can be replaced by the first record from the next page.
      // Prefer that new record to jumping backwards or leaving it below the viewport.
      const replacement =
        saved?.lastRowIndex === undefined
          ? undefined
          : region?.querySelectorAll<HTMLElement>('tbody tr th [data-list-return-target]')[
              saved.lastRowIndex
            ];
      const record =
        records.find(
          (element) =>
            element.dataset.listReturnTarget === target &&
            (!keepRowOnChange || !element.closest('details:not([open])')),
        ) ??
        replacement ??
        saved?.alternatives
          ?.map((candidate) =>
            records.find((element) => element.dataset.listReturnTarget === candidate),
          )
          .find(Boolean);
      if (!record) {
        page.current
          ?.querySelector<HTMLElement>('[data-page-title]')
          ?.focus({ preventScroll: keepRowOnChange });
        if (keepRowOnChange && saved) scrollWorkspace(saved.pageScroll);
        return;
      }
      if (!queuePanelOpen) record.focus({ preventScroll: true });
      if (saved) {
        if (region) {
          region.scrollLeft = saved.tableScroll;
          region.scrollTop = saved.tableScrollTop;
        }
        scrollWorkspace(saved.pageScroll);
      }
      restoreWorkspaceOffset(record, saved?.rowTop);
      if (!region?.contains(record)) return;
      const bounds = record.getBoundingClientRect();
      const viewport = region.getBoundingClientRect();
      if (
        bounds.top < Math.max(0, viewport.top) ||
        bounds.bottom > Math.min(innerHeight, viewport.bottom) ||
        bounds.left < Math.max(0, viewport.left) ||
        bounds.right > Math.min(innerWidth, viewport.right)
      )
        record.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, keepRowOnChange, location.key, position, queuePanelOpen, ready, returnTarget]);
  function rememberPosition(event: MouseEvent<HTMLElement>, anchor = event.currentTarget) {
    const target = event.currentTarget.dataset.listReturnTarget;
    if (
      !target ||
      !positions ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return false;
    const row = keepRowOnChange ? anchor.closest('tr') : null;
    const alternatives = [row, row?.nextElementSibling, row?.previousElementSibling].flatMap(
      (item) => {
        const neighbor = item?.querySelector<HTMLElement>('th [data-list-return-target]')?.dataset
          .listReturnTarget;
        return neighbor ? [neighbor] : [];
      },
    );
    positions.set(location.key, {
      url: identity,
      target,
      alternatives,
      lastRowIndex: row && !row.nextElementSibling ? row.sectionRowIndex : undefined,
      pageScroll: workspaceScrollTop(),
      rowTop: anchor.getBoundingClientRect().top,
      tableScroll: tableRegion.current?.scrollLeft ?? 0,
      tableScrollTop: tableRegion.current?.scrollTop ?? 0,
      advancedOpen: advanced.current?.open ?? false,
    });
    if (positions.size > 10) positions.delete(positions.keys().next().value!);
    return true;
  }
  return { page, tableRegion, advanced, rememberPosition, listUrl, listPositionKey: location.key };
}
