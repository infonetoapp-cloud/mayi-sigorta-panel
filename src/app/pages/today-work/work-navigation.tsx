import { createContext, useContext, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { BackLink } from '../../components/layout/BackLink';
import { RENEWALS_HOME } from '../../components/layout/navigation';
import type { WorkQueue } from './use-task-queue';
import { isRecoveryAnalysisLocation } from '../../../shared/renewal-analysis';
export interface WorkBookmark {
  taskId: string;
  queue: WorkQueue;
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
  panelKey?: string;
}
export interface FollowupPanelPosition {
  taskId: string;
  queue: WorkQueue;
  pageUrls: string[];
  scrollTop: number;
  queueSearch: string;
  appliedSearch: string;
}
interface Store {
  entries: Map<string, WorkBookmark>;
  followupPanels: Map<string, FollowupPanelPosition>;
  listPositions: Map<
    string,
    {
      url: string;
      target: string;
      alternatives?: string[];
      lastRowIndex?: number;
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
  communication: 'Görüşme sonrası',
  task: 'Sonraki arama',
  quotes: 'Teklifler',
  outcomes: 'Sonuç',
} as const;
/** Authenticated lifetime only. No DTOs, drafts, bodies, keys or browser storage. */
export function WorkNavigationProvider({ children }: { children: ReactNode }) {
  const store = useRef<Store>({
    entries: new Map(),
    followupPanels: new Map(),
    listPositions: new Map(),
  });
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
    return { to: '/today-work', state: { workContext: key }, label: 'Takip listesine dön' };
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
    (!/^\/(?:renewals|policies\/[A-Za-z0-9_-]+)?(?:\?[^#]*)?$/.test(value.to) &&
      !isRecoveryAnalysisLocation(value.to))
  )
    return undefined;
  const to = value.to.split('?')[0] === '/' ? RENEWALS_HOME : value.to;
  const panelKey = typeof value.panelKey === 'string' ? value.panelKey : undefined;
  return {
    to,
    origin: { to, positionKey: value.positionKey, panelKey },
    state: {
      followupQueueOpen: true,
      listPositionKey: value.positionKey,
      followupQueueRestoreKey: panelKey,
    },
    label: 'Takip listesine dön',
  };
}
export function ReturnToWork({ fallback = false }: { fallback?: boolean } = {}) {
  const target = useWorkReturnTarget();
  if (!target) return fallback ? <BackLink to="/today-work">Takip listesine dön</BackLink> : null;
  return (
    <BackLink to={target.to} state={target.state}>
      {target.label}
    </BackLink>
  );
}
