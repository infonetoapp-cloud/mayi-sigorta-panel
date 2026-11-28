import { createContext, useContext, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { BackLink } from '../../components/layout/BackLink';
import type { WorkQueue } from './use-task-queue';
export interface WorkBookmark {
  taskId: string;
  queue: WorkQueue;
  fromOverview?: boolean;
  followupQueueOrigin?: FollowupQueueOrigin;
  pageUrls: string[];
  pageScroll: number;
  queueScroll: number;
  rowTop?: number;
  queueOrigin?: { scroll: number; top?: number };
  returnFocus?: 'customer' | 'policy' | 'queue-row' | 'closed-task';
  operationScroll?: number;
  queueSearch?: string;
  appliedSearch?: string;
  queueBucket?: string;
  sections: Record<string, boolean>;
}
interface FollowupQueueOrigin {
  to: string;
  positionKey: string;
}
interface Store {
  entries: Map<string, WorkBookmark>;
  listPositions: Map<
    string,
    {
      url: string;
      target: string;
      pageScroll: number;
      rowTop?: number;
      tableScroll: number;
      tableScrollTop: number;
      advancedOpen: boolean;
    }
  >;
}
const Context = createContext<Store | null>(null);
export const workSectionLabels = {
  communication: 'İletişim',
  task: 'Görev işlemleri',
  quotes: 'Teklifler',
  outcomes: 'Yenileme sonucu',
} as const;
/** Authenticated lifetime only. No DTOs, drafts, bodies, keys or browser storage. */
export function WorkNavigationProvider({ children }: { children: ReactNode }) {
  const store = useRef<Store>({ entries: new Map(), listPositions: new Map() });
  return <Context.Provider value={store.current}>{children}</Context.Provider>;
}
export function useWorkNavigation() {
  return useContext(Context);
}
export function workUrl(taskId: string, queue: WorkQueue) {
  return '/today-work?' + new URLSearchParams({ task: taskId, queue });
}
export function useWorkReturnBookmark() {
  const route = useLocation();
  const store = useWorkNavigation();
  const key: unknown = route.state?.workReturn;
  if (typeof key !== 'string') return;
  const bookmark = store?.entries.get(key);
  return bookmark && { key, bookmark };
}
export function useWorkReturnTarget() {
  const queueReturn = useFollowupQueueReturn();
  const origin = useWorkReturnBookmark();
  if (queueReturn) return queueReturn;
  if (!origin) return;
  const { bookmark, key } = origin;
  if (bookmark.returnFocus === 'closed-task')
    return { to: '/today-work', state: { workContext: key }, label: 'Takip kuyruğuna dön' };
  const section = (Object.keys(workSectionLabels) as Array<keyof typeof workSectionLabels>)
    .reverse()
    .find((id) => bookmark.sections[workSectionLabels[id]]);
  return {
    to: workUrl(bookmark.taskId, bookmark.queue) + (section ? `&work=${section}` : ''),
    state: { workContext: key, followupQueueOrigin: bookmark.followupQueueOrigin },
    label: bookmark.returnFocus === 'queue-row' ? 'Takibe dön' : 'Seçili takibe dön',
  };
}
export function useFollowupQueueReturn() {
  const route = useLocation();
  const value = route.state?.followupQueueOrigin as Partial<FollowupQueueOrigin> | undefined;
  if (
    typeof value?.to !== 'string' ||
    typeof value.positionKey !== 'string' ||
    !/^\/(?:renewals|policies\/[A-Za-z0-9_-]+)?(?:\?[^#]*)?$/.test(value.to)
  )
    return undefined;
  return {
    to: value.to,
    origin: { to: value.to, positionKey: value.positionKey },
    state: { followupQueueOpen: true, listPositionKey: value.positionKey },
    label: 'Takip kuyruğuna dön',
  };
}
export function ReturnToWork({ fallback = false }: { fallback?: boolean } = {}) {
  const target = useWorkReturnTarget();
  if (!target) return fallback ? <BackLink to="/today-work">Takip kuyruğuna dön</BackLink> : null;
  return (
    <BackLink to={target.to} state={target.state}>
      {target.label}
    </BackLink>
  );
}
