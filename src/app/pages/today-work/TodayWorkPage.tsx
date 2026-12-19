import { searchText } from '../../search-text';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  ArrowRight,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  FileText,
  UserRound,
} from 'lucide-react';
import type { RenewalStateCode, TodayTaskDto, WorkTaskDto } from '../../../shared/types';
import { PageHeader } from '../../components/layout/PageContainer';
import {
  restoreWorkspaceOffset,
  scrollWorkspace,
  workspaceScrollTop,
} from '../../components/layout/workspace-scroll';
import { NavigationDecision } from '../../components/layout/NavigationDecision';
import { ReturnToRecords } from '../../components/layout/OperationalNavigation';
import { Button } from '../../components/ui/button';
import { SavedPolicyReceipt } from '../policies/PolicyNextSteps';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/ui/card';
import { CustomerActiveBranches } from '../customers/CustomerActiveBranches';
import { CustomerActivity } from '../customers/CustomerPresence';
import { CustomerCallFact } from '../customers/CustomerCallFact';
import { customerHistoryReturn } from '../customers/customer-history-navigation';
import { useTaskQueue, type WorkQueue } from './use-task-queue';
import { RenewalInteractionsSection } from './RenewalInteractionsSection';
import type { InteractionRisk } from './interaction-model';
import { TaskOperationsSection, type TaskOperationRisk } from './TaskOperationsSection';
import type { QuoteRisk } from './RenewalQuotesSection';
import { TodayRenewalOffers } from './TodayRenewalOffers';
import { registerQuotePopGuard } from './quote-navigation';
import { RenewalOutcomesSection } from './RenewalOutcomesSection';
import { OperationSelector, OperationPanel } from '../../components/workspace/OperationWorkspace';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { WorkQueueTable, workQueueBuckets } from './WorkQueueTable';
import { renewalWorkAction, workStatuses, WorkStatus } from './work-presentation';
import {
  useWorkNavigation,
  useFollowupQueueReturn,
  workUrl,
  workSectionLabels,
  type WorkBookmark,
} from './work-navigation';

const states: Record<RenewalStateCode, string> = {
  CONTACT_PENDING: 'Açık',
  CONTACTED: 'Görüşüldü',
  QUOTE_PREPARING: 'Teklif hazırlanıyor',
  QUOTE_SENT: 'Teklif gönderildi',
  AWAITING_RESPONSE: 'Yanıt bekleniyor',
  WON: 'Yenilendi',
  LOST: 'Yenilenmedi',
  VOIDED: 'Geçersiz',
};
function due(value: string, timezone: string, dateOnly = false) {
  try {
    return new Intl.DateTimeFormat('tr-TR', {
      timeZone: timezone,
      dateStyle: 'medium',
      ...(!dateOnly ? { timeStyle: 'short' as const } : {}),
    }).format(new Date(value));
  } catch {
    return 'Tarih kullanılamıyor';
  }
}
function restoreQueuePosition(target: HTMLElement, scroll: number, savedTop: number | undefined) {
  target.focus({ preventScroll: true });
  scrollWorkspace(scroll);
  restoreWorkspaceOffset(target, savedTop);
}
function selectionKey(view: WorkQueue, authority: number, task: TodayTaskDto) {
  return `${view}:${authority}:${task.taskId}:${task.renewalId}`;
}
function Workspace({ owner }: { owner: boolean }) {
  const navigate = useNavigate();
  const route = useLocation();
  const navigation = useWorkNavigation();
  const [bookmark] = useState<WorkBookmark | undefined>(() => {
    const key: unknown = route.state?.workContext;
    const saved = navigation?.entries.get(typeof key === 'string' ? key : route.key);
    if (saved) return saved.queue === 'WORK' ? saved : { ...saved, queue: 'WORK', pageUrls: [] };
    const params = new URLSearchParams(route.search);
    const taskId = params.get('task');
    if (!taskId) return undefined;
    const matching = [...(navigation?.entries.values() ?? [])]
      .reverse()
      .find(
        (entry) =>
          entry.taskId === taskId &&
          entry.queue === 'WORK' &&
          entry.returnFocus !== 'queue-row' &&
          entry.returnFocus !== 'closed-task',
      );
    if (matching) return matching;
    const section = Object.entries(workSectionLabels).find(
      ([id]) => id === params.get('work'),
    )?.[1];
    return {
      taskId,
      queue: 'WORK',
      pageUrls: [],
      pageScroll: 0,
      queueScroll: 0,
      sections: section ? { [section]: true } : {},
    };
  });
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [queueSearch, setQueueSearch] = useState(bookmark?.queueSearch ?? '');
  const [queueBucket, setQueueBucket] = useState(bookmark?.queueBucket ?? 'ALL');
  const [focusedSection, setFocusedSection] = useState<{
    key: string | null;
    title: string | null;
  } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  function stay() {
    document.querySelector<HTMLDialogElement>('.navigation-decision')?.close?.();
    setLeave(null);
    overview.current?.focus({ preventScroll: true });
  }
  const [outcomeLink, setOutcomeLink] = useState<{
    renewalId: string;
    customerId: string;
    message: string;
    policyId?: string;
    returnKey: string;
  } | null>(null);
  const [operationMessage, setOperationMessage] = useState(''),
    [operationUnresolved, setOperationUnresolved] = useState(false);
  const operationRisk = useRef<{ key: string; risk: TaskOperationRisk } | null>(null);
  const quoteRisk = useRef<{ key: string; risk: QuoteRisk } | null>(null);
  const terminalRisk = useRef<{ key: string; risk: TaskOperationRisk } | null>(null);
  const [terminalBlocking, setTerminalBlocking] = useState(false);
  const [quoteBlocking, setQuoteBlocking] = useState(false);
  const [communicationPinned, setCommunicationPinned] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  // "Poliçeleştir" on an offer row opens the policy step for that chosen price.
  const [issueRequest, setIssueRequest] = useState<{
    taskId: string;
    revisionId: string;
    n: number;
  } | null>(null);
  const [rescheduleNotice, setRescheduleNotice] = useState('');
  const [undo, setUndo] = useState<{ taskId: string; renewalId: string; dueAt: string } | null>(
    null,
  );
  const rescheduleFrom = useRef<string | null>(null);
  const rescheduleRisk = useRef<{ key: string; risk: TaskOperationRisk } | null>(null);
  const [taskPinned, setTaskPinned] = useState(false);
  const leaveHeading = useRef<HTMLHeadingElement>(null),
    activeInteraction = useRef<string | null>(null),
    interactionRisk = useRef<{ key: string; risk: InteractionRisk } | null>(null);
  const queue = useTaskQueue(owner, bookmark),
    [selection, setSelection] = useState<{
      id: string;
      queue: WorkQueue;
      authority: number;
    } | null>(null);
  const overview = useRef<HTMLHeadingElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    operationRegion = useRef<HTMLDivElement>(null),
    sectionScroll = useRef<number | null>(null),
    customerLink = useRef<HTMLAnchorElement>(null),
    policyLink = useRef<HTMLAnchorElement>(null),
    returnFocus = useRef(false),
    buttons = useRef(new Map<string, HTMLElement>());
  const actionOrigin = useRef<{ taskId: string; scroll: number; top?: number } | null>(
    bookmark?.queueOrigin ? { taskId: bookmark.taskId, ...bookmark.queueOrigin } : null,
  );
  const contextRows = queue.data
    ? queue.view === 'UNASSIGNED'
      ? queue.data.unassignedItems
      : queue.data.items
    : [];
  const items = queue.data?.sharedTaskId
    ? contextRows.filter((task) => task.taskId !== queue.data?.sharedTaskId)
    : contextRows;
  const selected =
    selection?.queue === queue.view && selection.authority === queue.authority
      ? contextRows.find(
          (task): task is TodayTaskDto => task.kind !== 'GENERAL' && task.taskId === selection.id,
        )
      : undefined;
  const historyReturn = customerHistoryReturn(route.state, selected?.customerId);
  const queueReturn = useFollowupQueueReturn();
  const returnToQueuePanel = queueReturn
    ? (message?: string) =>
        void navigate(queueReturn.to, {
          state: { ...queueReturn.state, followupQueueMessage: message },
          replace: true,
        })
    : undefined;
  const returnToHistory = historyReturn
    ? () => void navigate(historyReturn.to, { state: historyReturn.state, replace: true })
    : undefined;
  useEffect(() => {
    if (queue.restoredSelection && bookmark?.returnFocus !== 'queue-row')
      setSelection({ ...queue.restoredSelection, queue: queue.view });
  }, [bookmark, queue.restoredSelection]);
  function remember(returnFocus: NonNullable<WorkBookmark['returnFocus']>) {
    if (!selected || !navigation) return;
    const origin = actionOrigin.current;
    const queueOrigin =
      origin?.taskId === selected.taskId ? { scroll: origin.scroll, top: origin.top } : undefined;
    const sections: Record<string, boolean> = {};
    document.querySelectorAll('.workspace-section').forEach((element) => {
      const title = element.getAttribute('data-title');
      if (title) sections[title] = element.getAttribute('data-open') === 'true';
    });
    navigation.entries.set(route.key, {
      taskId: selected.taskId,
      queue: queue.view,
      followupQueueOrigin: queueReturn?.origin,
      pageUrls: queue.pageUrls(),
      pageScroll: returnFocus === 'closed-task' ? (queueOrigin?.scroll ?? 0) : workspaceScrollTop(),
      queueOrigin,
      returnFocus,
      queueScroll:
        document.querySelector('.today-queue > [data-slot="card-content"]')?.scrollTop ?? 0,
      operationScroll: document.querySelector('.crm-operation-region')?.scrollTop ?? 0,
      sections,
      queueSearch,
      appliedSearch: queue.searchTerm,
      queueBucket,
    });
    if (navigation.entries.size > 10)
      navigation.entries.delete(navigation.entries.keys().next().value!);
  }
  function rememberQueueRow(task: WorkTaskDto) {
    if (!navigation) return;
    navigation.entries.set(route.key, {
      taskId: task.taskId,
      queue: queue.view,
      pageUrls: queue.pageUrls(),
      pageScroll: workspaceScrollTop(),
      returnFocus: 'queue-row',
      rowTop: buttons.current.get(task.taskId)?.getBoundingClientRect().top,
      queueScroll:
        document.querySelector('.today-queue > [data-slot="card-content"]')?.scrollTop ?? 0,
      sections: {},
      queueSearch,
      appliedSearch: queue.searchTerm,
      queueBucket,
    });
    if (navigation.entries.size > 10)
      navigation.entries.delete(navigation.entries.keys().next().value!);
  }

  function sectionHint(id: keyof typeof workSectionLabels, open: boolean) {
    setFocusedSection({ key: interactionKey, title: open ? workSectionLabels[id] : null });
    const params = new URLSearchParams(route.search);
    if (open) params.set('work', id);
    else if (params.get('work') === id) params.delete('work');
    void navigate(
      { pathname: '/today-work', search: '?' + params },
      { replace: true, state: route.state },
    );
  }
  const bookmarkRestored = useRef(false);
  useEffect(() => {
    if (
      bookmarkRestored.current ||
      bookmark?.returnFocus !== 'closed-task' ||
      !queue.data ||
      queue.loading ||
      queue.failure
    )
      return;
    const frame = requestAnimationFrame(() => {
      bookmarkRestored.current = true;
      heading.current?.focus({ preventScroll: true });
      const list = document.querySelector('.today-queue > [data-slot="card-content"]');
      if (list) list.scrollTop = bookmark.queueScroll;
      scrollWorkspace(bookmark.pageScroll);
    });
    return () => cancelAnimationFrame(frame);
  }, [bookmark, queue.data, queue.loading, queue.failure]);
  useEffect(() => {
    if (
      bookmarkRestored.current ||
      !bookmark ||
      bookmark.returnFocus === 'closed-task' ||
      queue.restoredSelection?.id !== bookmark.taskId ||
      queue.restoredSelection.authority !== queue.authority ||
      (selected?.taskId !== bookmark.taskId &&
        !items.some(
          (item) =>
            item.taskId === bookmark.taskId &&
            (bookmark.returnFocus === 'queue-row' || item.kind === 'GENERAL'),
        ))
    )
      return;
    const frame = requestAnimationFrame(() => {
      bookmarkRestored.current = true;
      const link =
        bookmark.returnFocus === 'customer'
          ? customerLink.current
          : bookmark.returnFocus === 'policy'
            ? policyLink.current
            : bookmark.returnFocus === 'queue-row'
              ? (buttons.current.get(bookmark.taskId) ?? heading.current)
              : null;
      if (bookmark.returnFocus && bookmark.returnFocus !== 'queue-row')
        (link ?? overview.current)?.focus({ preventScroll: true });
      if (
        !bookmark.returnFocus &&
        !bookmark.pageScroll &&
        !bookmark.queueScroll &&
        !bookmark.operationScroll
      )
        return;
      const list = document.querySelector('.today-queue > [data-slot="card-content"]');
      if (list) list.scrollTop = bookmark.queueScroll;
      const area = document.querySelector('.crm-operation-region');
      if (area) area.scrollTop = bookmark.operationScroll ?? 0;
      if (bookmark.returnFocus === 'queue-row' && link)
        restoreQueuePosition(link, bookmark.pageScroll, bookmark.rowTop);
      else scrollWorkspace(bookmark.pageScroll);
    });
    return () => cancelAnimationFrame(frame);
  }, [selected?.taskId, bookmark, items, queue.restoredSelection, queue.authority]);
  const interactionKey = selected ? selectionKey(queue.view, queue.authority, selected) : null;
  activeInteraction.current = interactionKey;
  const onQuoteRisk = useCallback(
    (risk: QuoteRisk) => {
      if (!interactionKey || activeInteraction.current !== interactionKey) return;
      quoteRisk.current = { key: interactionKey, risk };
      setQuoteBlocking(risk.dirty || risk.unresolved);
    },
    [interactionKey],
  );
  function canOperateQuote() {
    if (activeInteraction.current !== interactionKey) return false;
    const taskRisk = operationRisk.current?.key === interactionKey && operationRisk.current.risk;
    const outcomeRisk = terminalRisk.current?.key === interactionKey && terminalRisk.current.risk;
    return !(
      (taskRisk && (taskRisk.dirty || taskRisk.unresolved)) ||
      (outcomeRisk && (outcomeRisk.dirty || outcomeRisk.unresolved)) ||
      // A call note being typed does not block offers: the call save re-reads the follow-up first.
      (interactionRisk.current?.key === interactionKey &&
        ['uncertain', 'saved-unread'].includes(interactionRisk.current.risk))
    );
  }
  // Offer amounts live inside "Görüşme sonrası"; old links to the offers section open it there.
  const panelTitle = (title: string | null | undefined) =>
    title === workSectionLabels.quotes ? workSectionLabels.communication : title;
  function sectionActive(title: string) {
    if (focusedSection?.key === interactionKey) return panelTitle(focusedSection.title) === title;
    const restored =
      selected?.taskId === bookmark?.taskId
        ? Object.values(workSectionLabels)
            .filter((label) => bookmark?.sections[label])
            .at(-1)
        : undefined;
    const requested = new URLSearchParams(route.search).get('work');
    const requestedTitle = Object.entries(workSectionLabels).find(([id]) => id === requested)?.[1];
    return title === panelTitle(requestedTitle ?? restored ?? workSectionLabels.communication);
  }
  useEffect(() => {
    if (interactionKey) setOperationMessage('');
  }, [interactionKey]);
  // A time change refreshes the queue; stay on the same follow-up and keep its receipt.
  const reselect = useRef<string | null>(null);
  const noticeTask = useRef<string | null>(null);
  useEffect(() => {
    const id = reselect.current;
    if (!id || selected) return;
    if (contextRows.some((task) => task.kind !== 'GENERAL' && task.taskId === id)) {
      reselect.current = null;
      setSelection({ id, queue: queue.view, authority: queue.authority });
    }
  }, [queue.authority, queue.data, queue.view, selected]);
  useEffect(() => {
    if (!selected || selected.taskId === noticeTask.current) return;
    noticeTask.current = selected.taskId;
    setRescheduling(false);
    setRescheduleNotice('');
    setUndo(null);
    rescheduleRisk.current = null;
  }, [selected?.taskId]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(timer);
  }, [undo]);
  function canOperateTask() {
    if (activeInteraction.current !== interactionKey) return false;
    if (
      terminalRisk.current?.key === interactionKey &&
      (terminalRisk.current.risk.dirty || terminalRisk.current.risk.unresolved)
    )
      return false;
    if (
      quoteRisk.current?.key === interactionKey &&
      (quoteRisk.current.risk.dirty || quoteRisk.current.risk.unresolved)
    ) {
      setOperationMessage(
        'Teklifler bölümünde kaydedilmemiş bir tutar var. Önce onu kaydedin veya vazgeçin.',
      );
      return false;
    }
    if (
      interactionRisk.current?.key === interactionKey &&
      interactionRisk.current.risk !== 'clean'
    ) {
      setOperationMessage(
        'Görüşme sonrası formunda kaydedilmemiş bilgi var. Önce onu kaydedin veya temizleyin.',
      );
      return false;
    }
    return true;
  }
  async function undoReschedule() {
    const target = undo,
      task = selected;
    setUndo(null);
    if (!target || !task || task.taskId !== target.taskId) return;
    setRescheduleNotice('Geri alınıyor…');
    try {
      const csrf = await getCsrfToken();
      const response = await fetch(
        `/api/renewals/${encodeURIComponent(target.renewalId)}/tasks/${encodeURIComponent(target.taskId)}/reschedule`,
        {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            expectedRenewalVersion: task.renewalVersion,
            expectedTaskVersion: task.taskVersion,
            dueAt: target.dueAt,
          }),
        },
      );
      if (response.status === 401) {
        parseAppError(401);
        return;
      }
      if (response.status === 403) invalidateCsrfToken();
      const body = (await response.json().catch(() => null)) as {
        success?: boolean;
        data?: { taskId?: string; dueAt?: string; taskVersion?: number };
      } | null;
      if (
        !response.ok ||
        !body?.success ||
        body.data?.taskId !== target.taskId ||
        body.data.dueAt !== target.dueAt ||
        body.data.taskVersion !== task.taskVersion + 1
      )
        throw new Error('UNDO_FAILED');
      const fresh = await queue.readOperation(target.taskId, new AbortController().signal);
      reselect.current = target.taskId;
      fresh.apply();
      setRescheduleNotice(
        `Geri alındı. Takip zamanı yine ${due(target.dueAt, queue.data?.timezone ?? 'Europe/Istanbul')}.`,
      );
    } catch {
      setRescheduleNotice('Geri alınamadı. "Zamanı değiştir" ile elle düzeltebilirsiniz.');
    }
  }
  useEffect(() => {
    setLeave(null);
    interactionRisk.current = null;
    operationRisk.current = null;
    quoteRisk.current = null;
    terminalRisk.current = null;
    setTerminalBlocking(false);
    setQuoteBlocking(false);
    setOperationUnresolved(false);
    setCommunicationPinned(false);
    setTaskPinned(false);
  }, [queue.authority, queue.view]);
  function guarded(action: () => void) {
    if (
      (terminalRisk.current?.key === interactionKey && terminalRisk.current.risk.unresolved) ||
      (interactionRisk.current?.key === interactionKey &&
        ['uncertain', 'saved-unread'].includes(interactionRisk.current.risk))
    ) {
      setOperationMessage(
        'Son kaydın sonucu henüz belli değil. Listeye dönmeden önce ilgili bölümde kontrol edin.',
      );
      return;
    }
    if (quoteRisk.current?.key === interactionKey && quoteRisk.current.risk.unresolved) {
      setOperationMessage('Listeye dönmeden önce teklif kaydının sonucunu kontrol edin.');
      return;
    }
    if (
      (operationRisk.current?.key === interactionKey && operationRisk.current.risk.unresolved) ||
      (rescheduleRisk.current?.key === interactionKey && rescheduleRisk.current.risk.unresolved)
    ) {
      setOperationMessage(
        'Görev işleminin sonucu çözülmeden liste veya hedef değiştirilemez. Aynı isteği ya da yalnız okumayı yeniden deneyin; işlem iptal edilmiş değildir.',
      );
      return;
    }
    if (
      interactionKey &&
      ((interactionRisk.current?.key === interactionKey &&
        interactionRisk.current.risk !== 'clean') ||
        (operationRisk.current?.key === interactionKey && operationRisk.current.risk.dirty) ||
        (quoteRisk.current?.key === interactionKey && quoteRisk.current.risk.dirty) ||
        (terminalRisk.current?.key === interactionKey && terminalRisk.current.risk.dirty))
    )
      setLeave(() => action);
    else action();
  }
  useEffect(() => {
    if (!interactionKey) return;
    const index = history.state?.idx as unknown;
    let restoring = false;
    let confirmedPop = false;
    const quoteAtRisk = () =>
      (quoteRisk.current?.key === interactionKey &&
        (quoteRisk.current.risk.dirty || quoteRisk.current.risk.unresolved)) ||
      (terminalRisk.current?.key === interactionKey &&
        (terminalRisk.current.risk.dirty || terminalRisk.current.risk.unresolved)) ||
      (operationRisk.current?.key === interactionKey &&
        (operationRisk.current.risk.dirty || operationRisk.current.risk.unresolved)) ||
      (interactionRisk.current?.key === interactionKey && interactionRisk.current.risk !== 'clean');
    const unresolved = () =>
      (quoteRisk.current?.key === interactionKey && quoteRisk.current.risk.unresolved) ||
      (terminalRisk.current?.key === interactionKey && terminalRisk.current.risk.unresolved) ||
      (operationRisk.current?.key === interactionKey && operationRisk.current.risk.unresolved) ||
      (interactionRisk.current?.key === interactionKey &&
        ['uncertain', 'saved-unread'].includes(interactionRisk.current.risk));
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (
        !quoteAtRisk() ||
        !(link instanceof HTMLAnchorElement) ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        link.hasAttribute('download') ||
        (link.target && link.target !== '_self') ||
        link.href === location.href
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      document.dispatchEvent(new Event('mayi-navigation-attention'));
      if (unresolved()) {
        setOperationMessage(
          'Başka bir sayfaya geçmeden önce bu takipteki kaydın sonucunu kontrol edin.',
        );
        return;
      }
      const url = new URL(link.href);
      setLeave(() => () => {
        if (url.origin === location.origin) void navigate(url.pathname + url.search + url.hash);
        else location.assign(url.href);
      });
    };
    const pop = (event: PopStateEvent) => {
      if (confirmedPop) {
        confirmedPop = false;
        return;
      }
      if (restoring) {
        restoring = false;
        event.stopImmediatePropagation();
        return;
      }
      const next = event.state?.idx as unknown;
      if (
        !quoteAtRisk() ||
        !Number.isSafeInteger(index) ||
        !Number.isSafeInteger(next) ||
        next === index
      )
        return;
      // The early AuthShell boundary invokes this before Router's native listener.
      // Restore its same-document index without storing the draft/key in history.
      event.stopImmediatePropagation();
      restoring = true;
      history.go((index as number) - (next as number));
      document.dispatchEvent(new Event('mayi-navigation-attention'));
      if (!unresolved()) {
        setLeave(() => () => {
          confirmedPop = true;
          history.go((next as number) - (index as number));
        });
      }
      setOperationMessage(
        'Sayfadan çıkılmadı: kaydedilmemiş ya da sonucu belli olmayan bir kayıt var. Önce onu kaydedin veya vazgeçin.',
      );
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (quoteAtRisk()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    const removePopGuard = registerQuotePopGuard(pop);
    return () => {
      document.removeEventListener('click', click, true);
      removeEventListener('beforeunload', unload);
      removePopGuard();
    };
  }, [interactionKey, navigate]);
  useEffect(() => {
    if (leave) leaveHeading.current?.focus();
  }, [leave]);
  useEffect(() => {
    if (operationMessage) notice.current?.focus({ preventScroll: true });
  }, [operationMessage]);
  useEffect(() => {
    if (selected) {
      if (bookmarkRestored.current || selected.taskId !== bookmark?.taskId || !bookmark.returnFocus)
        overview.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      const origin = actionOrigin.current;
      const action =
        origin &&
        buttons.current.get(origin.taskId)?.closest('tr')?.querySelector('button.work-row-action');
      if (origin && action instanceof HTMLButtonElement) {
        restoreQueuePosition(action, origin.scroll, origin.top);
      } else {
        heading.current?.focus();
      }
    }
  }, [selected, bookmark]);
  function keyboard(event: KeyboardEvent<HTMLElement>, task: (typeof items)[number]) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const renderedItems = workQueueBuckets.flatMap((bucket) =>
      visibleItems.filter((row) => row.bucket === bucket),
    );
    const index = renderedItems.findIndex((row) => row.taskId === task.taskId);
    const next =
      event.key === 'ArrowDown'
        ? Math.min(index + 1, renderedItems.length - 1)
        : event.key === 'ArrowUp'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : renderedItems.length - 1;
    const row = renderedItems[next];
    if (!row) return;
    event.preventDefault();
    buttons.current.get(row.taskId)?.focus();
  }
  const hasMore = queue.view === 'UNASSIGNED' ? queue.data?.unassignedHasMore : queue.data?.hasMore;
  const draftSearch = searchText(queueSearch);
  const appliedSearch = queueSearch.trim() === queue.searchTerm;
  const visibleItems = items.filter(
    (task) =>
      (queueBucket === 'ALL' || task.bucket === queueBucket) &&
      (appliedSearch ||
        searchText(
          `${task.customerDisplayName} ${task.customerPhone ?? ''} ${task.policyNumber ?? ''} ${task.kind === 'GENERAL' ? '' : (task.policyVehicleLabel ?? '')} ${task.title} ${task.kind === 'GENERAL' ? (task.branchName ?? '') : (task.policyBranchName ?? '')}`,
        ).includes(draftSearch)),
  );
  const operationIds: Array<keyof typeof workSectionLabels> = ['communication', 'task', 'outcomes'];
  const activeOperation =
    operationIds.find((id) => sectionActive(workSectionLabels[id])) ?? 'communication';
  const nextOperation = useRef<keyof typeof workSectionLabels | null>(null);
  function openOperation(id: keyof typeof workSectionLabels, moveFocus = false) {
    if (id === activeOperation) return;
    const anchor = operationRegion.current;
    const tabs = anchor?.previousElementSibling;
    const scroll = workspaceScrollTop();
    sectionScroll.current = scroll;
    if (anchor && tabs) {
      const offset = anchor.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
      if (offset < -1) sectionScroll.current = Math.max(0, scroll + offset);
    }
    if (moveFocus) nextOperation.current = id;
    sectionHint(id, true);
  }
  const quoteView = !!selected && activeOperation === 'communication';
  const detailView = !!selected;
  useLayoutEffect(() => {
    if (sectionScroll.current === null) return;
    const top = sectionScroll.current;
    sectionScroll.current = null;
    if (Math.abs(workspaceScrollTop() - top) > 1) scrollWorkspace(top);
    if (nextOperation.current === activeOperation) {
      nextOperation.current = null;
      operationRegion.current?.previousElementSibling
        ?.querySelector<HTMLElement>('button[aria-pressed="true"]')
        ?.focus({ preventScroll: true });
    }
  }, [activeOperation]);
  const operationRisks = {
    communication: communicationPinned || quoteBlocking,
    task: taskPinned,
    quotes: quoteBlocking,
    outcomes: terminalBlocking,
  };
  const taskFacts = selected && queue.data && (
    <details key={selected.taskId} className="today-contact-details">
      <summary>
        Müşteri ve poliçe ayrıntıları
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="today-contact-details-body">
        <dl className="today-task-facts">
          {selected.policyInsurerName && (
            <div>
              <dt>Sigorta şirketi</dt>
              <dd>{selected.policyInsurerName}</dd>
            </div>
          )}
          {selected.policyVehicleLabel && (
            <div>
              <dt>Araç</dt>
              <dd>{selected.policyVehicleLabel}</dd>
            </div>
          )}
          {selected.policyNumber && (
            <div>
              <dt>Poliçe numarası</dt>
              <dd>{selected.policyNumber}</dd>
            </div>
          )}
          <div>
            <dt>İşin durumu</dt>
            <dd>
              <span className="today-stage">
                {states[selected.renewalState] ?? selected.renewalState}
              </span>
            </dd>
          </div>
          {selected.policyInsurerCustomerNumber && (
            <div>
              <dt>Sigorta şirketindeki müşteri no</dt>
              <dd>{selected.policyInsurerCustomerNumber}</dd>
            </div>
          )}
          {selected.customerEmail && (
            <div className="today-contact-email">
              <dt>E-posta</dt>
              <dd>{selected.customerEmail}</dd>
            </div>
          )}
        </dl>
      </div>
    </details>
  );
  const recordLinks = selected && (
    <nav className="today-context-links today-record-links" aria-label="Seçili kayıtlar">
      <Button asChild variant="outline" size="sm">
        <Link
          to={`/customers/${encodeURIComponent(selected.customerId)}`}
          ref={customerLink}
          onClick={() => remember('customer')}
          state={{ workReturn: route.key }}
        >
          Müşteri profilini aç
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
      {selected.policyId && (
        <Button asChild variant="outline" size="sm">
          <Link
            to={`/policies/${encodeURIComponent(selected.policyId)}`}
            ref={policyLink}
            onClick={() => remember('policy')}
            state={{ workReturn: route.key }}
          >
            Poliçeyi aç
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      )}
    </nav>
  );
  const operationSelector = (
    <OperationSelector
      active={activeOperation}
      showRetainedWork={false}
      onChange={(id) => openOperation(id as keyof typeof workSectionLabels)}
      items={operationIds.map((id) => ({
        id,
        label: workSectionLabels[id],
        risk: operationRisks[id],
        unresolved:
          id === 'communication'
            ? ['uncertain', 'saved-unread'].includes(interactionRisk.current?.risk ?? '') ||
              !!quoteRisk.current?.risk.unresolved
            : id === 'task'
              ? operationUnresolved
              : terminalRisk.current?.risk.unresolved,
      }))}
    />
  );
  const operationFeedback = operationMessage && (
    <div
      className={outcomeLink?.message === operationMessage ? 'today-outcome-receipt' : undefined}
    >
      <p ref={notice} tabIndex={-1} role="status">
        {operationMessage}
      </p>
      {outcomeLink?.message === operationMessage &&
        (outcomeLink.policyId ? (
          <SavedPolicyReceipt
            policyId={outcomeLink.policyId}
            customerId={outcomeLink.customerId}
            workReturn={outcomeLink.returnKey}
          />
        ) : (
          <Button asChild variant="outline">
            <Link to={`/renewals/${encodeURIComponent(outcomeLink.renewalId)}`}>
              Yenileme detayını aç
            </Link>
          </Button>
        ))}
    </div>
  );
  return (
    <div className="today-modern crm-workspace employee-workspace" data-detail={detailView}>
      {!selected && (
        <PageHeader
          title="Takip listesi"
          description={
            queue.data
              ? due(queue.data.todayLocalDate + 'T12:00:00Z', queue.data.timezone, true)
              : 'Günlük takip ve yenileme çalışma alanı'
          }
          action={
            returnToQueuePanel && (
              <ReturnToRecords onClick={() => returnToQueuePanel()}>
                Takip listesine dön
              </ReturnToRecords>
            )
          }
        />
      )}
      {queue.data && !selected && (
        <div className="work-time-filters" role="group" aria-label="Takip zamanı">
          {(['ALL', ...workQueueBuckets] as const).map((bucket) => (
            <Button
              key={bucket}
              variant="outline"
              type="button"
              aria-pressed={queueBucket === bucket}
              onClick={() => setQueueBucket(bucket)}
            >
              <span className="work-filter-label">
                {bucket === 'ALL' ? 'Tümü' : workStatuses[bucket].label}
              </span>
              <span className="work-filter-count" aria-hidden="true">
                {items.filter((item) => bucket === 'ALL' || item.bucket === bucket).length}
              </span>
            </Button>
          ))}
        </div>
      )}
      <div className="today-toolbar" hidden={detailView}>
        <Button
          variant="outline"
          onClick={() => {
            guarded(() => {
              setSelection(null);
              queue.refresh();
            });
          }}
        >
          Listeyi yenile
        </Button>
      </div>
      <div
        role="search"
        className="work-queue-search"
        aria-label="Takip araması"
        hidden={!!selected}
      >
        <form
          className="crm-queue-filters"
          method="get"
          action="/today-work"
          onSubmit={(event) => {
            event.preventDefault();
            if (queueSearch.trim() === queue.searchTerm) return;
            guarded(() => {
              setSelection(null);
              if (selected) {
                void navigate('/today-work?' + new URLSearchParams({ queue: queue.view }), {
                  replace: true,
                });
              }
              queue.search(queueSearch);
            });
          }}
        >
          <label htmlFor="work-queue-search">Yüklü takiplerde ara</label>
          <div className="work-queue-search-controls">
            <input
              id="work-queue-search"
              name="q"
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={80}
              value={queueSearch}
              onChange={(event) => setQueueSearch(event.target.value)}
              placeholder="Ad, telefon, plaka veya poliçe no"
            />
            <Button type="submit" variant="outline" aria-label="Tüm yetkili takiplerde ara">
              Ara
            </Button>
          </div>
          <small role="status">
            {queue.loading
              ? 'Takipler yükleniyor'
              : queue.data
                ? `${visibleItems.length} takip gösteriliyor · ${items.length} yüklü kayıt`
                : ''}
          </small>
        </form>
      </div>
      {queue.unavailable && <p role="alert">{queue.unavailable}</p>}
      {leave && (
        <NavigationDecision onStay={stay}>
          <h3 id="navigation-decision-title" ref={leaveHeading} tabIndex={-1}>
            Kaydedilmemiş değişiklik var
          </h3>
          <p>Ayrılırsanız bu ekranda yazdıklarınız kaybolur.</p>
          <Button variant="outline" onClick={stay}>
            Bu ekranda kal
          </Button>
          <Button
            onClick={() => {
              const action = leave;
              if (
                (terminalRisk.current?.key === interactionKey &&
                  terminalRisk.current.risk.unresolved) ||
                (interactionRisk.current?.key === interactionKey &&
                  ['uncertain', 'saved-unread'].includes(interactionRisk.current.risk))
              ) {
                setLeave(null);
                setOperationMessage('Önce son kaydın sonucunu kontrol edin.');
                return;
              }
              if (quoteRisk.current?.key === interactionKey && quoteRisk.current.risk.unresolved) {
                setLeave(null);
                setOperationMessage('Önce teklif kaydının sonucunu kontrol edin.');
                return;
              }
              if (
                operationRisk.current?.key === interactionKey &&
                operationRisk.current.risk.unresolved
              ) {
                setLeave(null);
                setOperationMessage('Önce takip kaydının sonucunu kontrol edin.');
                return;
              }
              setLeave(null);
              action();
            }}
          >
            Kaydetmeden ayrıl
          </Button>
        </NavigationDecision>
      )}
      {!selected && operationFeedback}
      {queue.loading && (
        <span role="status" className="crm-read-progress" aria-label="Görevler yükleniyor">
          •••
        </span>
      )}
      {queue.failure && (
        <div>
          <p role="alert">{queue.failure.message}</p>
          <Button
            variant="outline"
            disabled={!!queue.loading}
            onClick={() => guarded(() => queue.retry())}
          >
            Aynı sayfayı yeniden dene
          </Button>
        </div>
      )}
      {queue.data && (
        <>
          <div className="today-workspace" data-selected={!!selected}>
            <Card className="today-queue" aria-label="Takipler">
              <CardHeader>
                <CardTitle>
                  <span ref={heading} tabIndex={-1}>
                    {owner ? 'Açık işler' : 'Kendi işlerim'}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <WorkQueueTable
                  onNavigate={rememberQueueRow}
                  items={visibleItems}
                  returnedId={
                    bookmark?.returnFocus === 'queue-row' ? queue.restoredSelection?.id : undefined
                  }
                  timezone={queue.data.timezone}
                  onKeyDown={keyboard}
                  register={(id, node) => {
                    if (node) buttons.current.set(id, node);
                    else buttons.current.delete(id);
                  }}
                  onSelect={(task) =>
                    guarded(() => {
                      const action = buttons.current
                        .get(task.taskId)
                        ?.closest('tr')
                        ?.querySelector('.work-row-action');
                      actionOrigin.current = {
                        taskId: task.taskId,
                        scroll: workspaceScrollTop(),
                        top: action?.getBoundingClientRect().top,
                      };
                      setSelection({
                        id: task.taskId,
                        queue: queue.view,
                        authority: queue.authority,
                      });
                      const section = renewalWorkAction(task.renewalState).section;
                      setFocusedSection({
                        key: selectionKey(queue.view, queue.authority, task),
                        title: workSectionLabels[section],
                      });
                      void navigate(workUrl(task.taskId, queue.view) + `&work=${section}`, {
                        replace: true,
                      });
                    })
                  }
                />
                {!items.length && (
                  <p>
                    {queue.searchTerm
                      ? 'Aramanızla eşleşen takip bulunamadı.'
                      : 'Bu listede gösterilecek takip yok.'}
                  </p>
                )}
                {!!items.length && !visibleItems.length && (
                  <p>
                    {!appliedSearch && draftSearch
                      ? 'Yüklü takiplerde eşleşme yok. Ara ile tüm yetkili takipleri tarayın.'
                      : 'Bu sayfada seçilen zamana uygun takip yok.'}
                  </p>
                )}
                {hasMore && !queue.failure && (
                  <Button
                    variant="outline"
                    disabled={!!queue.loading}
                    onClick={() => {
                      if (
                        terminalRisk.current?.key === interactionKey &&
                        (terminalRisk.current.risk.dirty || terminalRisk.current.risk.unresolved)
                      ) {
                        setOperationMessage(
                          'Önce Sonuç bölümündeki formu kaydedin ya da vazgeçin.',
                        );
                        return;
                      }
                      if (
                        operationRisk.current?.key === interactionKey &&
                        operationRisk.current.risk.unresolved
                      ) {
                        setOperationMessage('Önce takip kaydının sonucunu kontrol edin.');
                        return;
                      }
                      if (
                        quoteRisk.current?.key === interactionKey &&
                        quoteRisk.current.risk.unresolved
                      ) {
                        setOperationMessage('Önce teklif kaydının sonucunu kontrol edin.');
                        return;
                      }
                      queue.more();
                    }}
                  >
                    {queue.searchTerm ? 'Daha fazla sonuç yükle' : 'Daha fazla iş yükle'}
                  </Button>
                )}
              </CardContent>
            </Card>
            <Card className="today-overview" aria-label="Seçili görev özeti">
              {selected && (
                <div className="today-detail-return">
                  <ReturnToRecords
                    onClick={() => {
                      guarded(() => {
                        if (returnToHistory) returnToHistory();
                        else if (returnToQueuePanel) returnToQueuePanel();
                        else {
                          returnFocus.current = true;
                          setSelection(null);
                          void navigate('/today-work', { replace: true });
                        }
                      });
                    }}
                  >
                    {historyReturn
                      ? 'Müşteri geçmişine dön'
                      : queueReturn
                        ? queueReturn.label
                        : 'Görev listesine dön'}
                  </ReturnToRecords>
                </div>
              )}
              <CardHeader>
                {selected ? (
                  <div className="today-contact-heading">
                    <span className="today-contact-icon">
                      <UserRound aria-hidden="true" />
                    </span>
                    <div className="today-contact-identity">
                      <h1 ref={overview} tabIndex={-1}>
                        {selected.customerDisplayName}
                      </h1>
                      <p>{selected.title}</p>
                    </div>
                    <div className="today-contact-status">
                      <WorkStatus bucket={selected.bucket} />
                    </div>
                  </div>
                ) : (
                  <CardTitle>Bir takip seçin</CardTitle>
                )}
              </CardHeader>
              <CardContent>
                {selected ? (
                  <>
                    <section className="today-summary" aria-label="Özet" tabIndex={-1}>
                      <dl className="today-contact-facts">
                        <div>
                          <dt>
                            <CalendarClock aria-hidden="true" /> Takip zamanı
                          </dt>
                          <dd className="today-due-fact">
                            <time dateTime={selected.dueAt}>
                              {due(selected.dueAt, queue.data.timezone)}
                            </time>
                            {!selected.needsReassignment && !rescheduling && (
                              <button
                                type="button"
                                className="today-due-change"
                                onClick={() => {
                                  if (
                                    operationRisk.current?.key === interactionKey &&
                                    (operationRisk.current.risk.dirty ||
                                      operationRisk.current.risk.unresolved)
                                  ) {
                                    setOperationMessage(
                                      'Sonraki arama bölümünde açık bir form var. Önce onu kaydedin veya vazgeçin.',
                                    );
                                    return;
                                  }
                                  if (!canOperateTask()) return;
                                  rescheduleFrom.current = selected.dueAt;
                                  setRescheduleNotice('');
                                  setUndo(null);
                                  setRescheduling(true);
                                }}
                              >
                                Zamanı değiştir
                              </button>
                            )}
                          </dd>
                        </div>
                        <CustomerCallFact
                          key={'call:' + selected.customerId}
                          customerId={selected.customerId}
                          phone={selected.customerPhone}
                          primaryContact={selected.primaryContact}
                        />
                        {selected.policyEndDate && (
                          <div>
                            <dt>
                              <CalendarDays aria-hidden="true" /> Poliçe vadesi
                            </dt>
                            <dd>{due(selected.policyEndDate, queue.data.timezone, true)}</dd>
                          </div>
                        )}
                        {selected.policyBranchName && (
                          <div>
                            <dt>
                              <FileText aria-hidden="true" /> Takip branşı
                            </dt>
                            <dd>{selected.policyBranchName}</dd>
                          </div>
                        )}
                      </dl>
                      <CustomerActivity customerId={selected.customerId} />
                      <CustomerActiveBranches customerId={selected.customerId} />
                    </section>
                    {rescheduling && (
                      <div className="today-reschedule">
                        <TaskOperationsSection
                          followupOnly
                          historyAction="reschedule"
                          key={'reschedule:' + interactionKey}
                          task={selected}
                          read={(signal, _result, closed) =>
                            queue.readOperation(selected.taskId, signal, closed)
                          }
                          canOperate={canOperateTask}
                          onRisk={(risk) => {
                            if (activeInteraction.current === interactionKey)
                              rescheduleRisk.current = { key: interactionKey!, risk };
                          }}
                          onDismissPlan={() => {
                            rescheduleRisk.current = null;
                            setRescheduling(false);
                          }}
                          onApplied={() => {
                            reselect.current = selected.taskId;
                            rescheduleRisk.current = null;
                            setRescheduling(false);
                            const previous = rescheduleFrom.current;
                            rescheduleFrom.current = null;
                            setRescheduleNotice('Takip zamanı güncellendi.');
                            // Undo moves the time back; a time already in the past cannot be restored.
                            if (previous && Date.parse(previous) > Date.now() + 60_000)
                              setUndo({
                                taskId: selected.taskId,
                                renewalId: selected.renewalId,
                                dueAt: previous,
                              });
                          }}
                        />
                      </div>
                    )}
                    {rescheduleNotice && !rescheduling && (
                      <div className="today-reschedule-receipt">
                        <p role="status">{rescheduleNotice}</p>
                        {undo && (
                          <Button variant="outline" onClick={() => void undoReschedule()}>
                            Geri al
                          </Button>
                        )}
                      </div>
                    )}
                    {recordLinks}
                    {taskFacts}
                    {operationSelector}
                    <div className="crm-operation-region" ref={operationRegion} tabIndex={-1}>
                      {operationFeedback}
                      <OperationPanel
                        key={'communication-panel:' + interactionKey}
                        id="communication"
                        title={workSectionLabels.communication}
                        active={sectionActive(workSectionLabels.communication)}
                      >
                        {terminalBlocking && (
                          <p role="status" className="interaction-blocked-note">
                            Sonuç bölümünde açık bir form var. Önce onu kaydedin veya vazgeçin.
                          </p>
                        )}
                        <div className="task-interaction-boundary">
                          <RenewalInteractionsSection
                            inlineForm
                            disabled={operationUnresolved || terminalBlocking}
                            submitBlockedReason={
                              quoteBlocking
                                ? 'Teklif tutarı henüz kaydedilmedi. Önce tablodaki kaydet düğmesine basın veya yazdığınızı silin.'
                                : undefined
                            }
                            between={
                              <fieldset
                                disabled={terminalBlocking}
                                className="task-interaction-boundary interaction-offers"
                              >
                                <legend className="sr-only">Teklif tutarları</legend>
                                <TodayRenewalOffers
                                  active={quoteView}
                                  task={selected}
                                  compareRenewal={async (signal) => {
                                    const fresh = await queue.readOperation(
                                      selected.taskId,
                                      signal,
                                    );
                                    return fresh.current?.renewalId === selected.renewalId
                                      ? fresh.current.renewalVersion
                                      : null;
                                  }}
                                  canOperate={canOperateQuote}
                                  onBlocked={() =>
                                    setOperationMessage(
                                      'Önceki kaydın sonucu bekleniyor. Birkaç saniye sonra yeniden deneyin.',
                                    )
                                  }
                                  onRisk={onQuoteRisk}
                                  onContinueToOutcome={() => openOperation('outcomes', true)}
                                  onIssue={(price) => {
                                    setIssueRequest({
                                      taskId: selected.taskId,
                                      revisionId: price.revisionId,
                                      n: Date.now(),
                                    });
                                    openOperation('outcomes', true);
                                  }}
                                />
                              </fieldset>
                            }
                            key={interactionKey}
                            renewalId={selected.renewalId}
                            recordName={
                              selected.policyNumber
                                ? `${selected.customerDisplayName} · ${selected.policyNumber}`
                                : selected.customerDisplayName
                            }
                            // Switching tabs keeps every section mounted, so a typed note is not lost.
                            onOpenOutcome={() => openOperation('outcomes', true)}
                            followupLatest={selected.policyEndDate}
                            followupTask={
                              taskPinned || selected.needsReassignment ? undefined : selected
                            }
                            onFollowupSaved={(message) => {
                              if (returnToHistory) {
                                returnToHistory();
                                return;
                              }
                              if (returnToQueuePanel) {
                                returnToQueuePanel(message);
                                return;
                              }
                              setSelection(null);
                              setOperationMessage(message);
                              void navigate('/today-work', { replace: true });
                              queue.refresh();
                            }}
                            onRiskChange={(risk) => {
                              if (activeInteraction.current === interactionKey) {
                                interactionRisk.current = { key: interactionKey!, risk };
                                setCommunicationPinned(risk !== 'clean');
                              }
                            }}
                          />
                        </div>
                      </OperationPanel>
                      <OperationPanel
                        key={'task-panel:' + interactionKey}
                        id="task"
                        title={workSectionLabels.task}
                        active={sectionActive(workSectionLabels.task)}
                      >
                        <fieldset
                          disabled={quoteBlocking || terminalBlocking}
                          className="task-interaction-boundary"
                        >
                          <legend className="sr-only">Sonraki arama</legend>
                          <TaskOperationsSection
                            followupOnly
                            allowCompleteOnly
                            key={'operations:' + interactionKey}
                            task={selected}
                            read={(signal, _result, closed) =>
                              queue.readOperation(selected.taskId, signal, closed)
                            }
                            canOperate={() => {
                              if (
                                rescheduleRisk.current?.key === interactionKey &&
                                (rescheduleRisk.current.risk.dirty ||
                                  rescheduleRisk.current.risk.unresolved)
                              )
                                return false;
                              return canOperateTask();
                            }}
                            onRisk={(risk) => {
                              if (activeInteraction.current === interactionKey) {
                                operationRisk.current = { key: interactionKey!, risk };
                                setOperationUnresolved(risk.unresolved);
                                setTaskPinned(risk.dirty || risk.unresolved);
                              }
                            }}
                            onApplied={(message) => setOperationMessage(message)}
                            onCompleted={
                              returnToHistory ??
                              (returnToQueuePanel &&
                                (() => returnToQueuePanel('Takip tamamlandı.')))
                            }
                          />
                        </fieldset>
                      </OperationPanel>
                      <OperationPanel
                        key={'outcome-panel:' + interactionKey}
                        id="outcomes"
                        title={workSectionLabels.outcomes}
                        active={sectionActive(workSectionLabels.outcomes)}
                      >
                        <RenewalOutcomesSection
                          cycleEnabled
                          lossCycleFrom={selected.policyEndDate ?? undefined}
                          key={'outcomes:' + interactionKey}
                          task={selected}
                          issueRequest={
                            issueRequest?.taskId === selected.taskId ? issueRequest : undefined
                          }
                          read={(signal) => queue.readOperation(selected.taskId, signal)}
                          canOperate={() => {
                            if (activeInteraction.current !== interactionKey) return false;
                            if (
                              (interactionRisk.current?.key === interactionKey &&
                                interactionRisk.current.risk !== 'clean') ||
                              (operationRisk.current?.key === interactionKey &&
                                (operationRisk.current.risk.dirty ||
                                  operationRisk.current.risk.unresolved)) ||
                              (quoteRisk.current?.key === interactionKey &&
                                (quoteRisk.current.risk.dirty || quoteRisk.current.risk.unresolved))
                            ) {
                              setOperationMessage(
                                'Önce kaydedilmemiş bilgiyi (görüşme, teklif tutarı veya sonraki arama) kaydedin ya da temizleyin.',
                              );
                              return false;
                            }
                            return true;
                          }}
                          onRisk={(risk) => {
                            if (activeInteraction.current === interactionKey) {
                              terminalRisk.current = { key: interactionKey!, risk };
                              setTerminalBlocking(risk.dirty || risk.unresolved);
                            }
                          }}
                          onApplied={(message, policyId) => {
                            if (activeInteraction.current !== interactionKey) return;
                            remember('closed-task');
                            setOperationMessage(message);
                            setOutcomeLink({
                              message,
                              renewalId: selected.renewalId,
                              customerId: selected.customerId,
                              policyId,
                              returnKey: route.key,
                            });
                            setSelection(null);
                            void navigate('/today-work', {
                              replace: true,
                              state: queueReturn
                                ? { followupQueueOrigin: queueReturn.origin }
                                : undefined,
                            });
                            queue.refresh(true);
                          }}
                        />
                      </OperationPanel>
                    </div>
                  </>
                ) : (
                  <p>Başlamak için listeden bir takip seçin.</p>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
export default function TodayWorkPage({ owner }: { owner: boolean }) {
  return <Workspace key={owner ? 'owner' : 'member'} owner={owner} />;
}
