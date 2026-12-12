import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router';
import type { AuthSessionDto } from '../../AuthShell';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { AccountMenu } from './AccountMenu';
import { PageContainer } from './PageContainer';
import { ClientUpdateNotice } from './ClientUpdateNotice';
import { AccessProvider } from '../../access';
import { AGENCY_OPERATIONS_PATH, navigation, workspaceSection } from './navigation';
import { scrollWorkspace } from './workspace-scroll';
import { useFollowupQueueReturn } from '../../pages/today-work/work-navigation';
import {
  isRecoveryAnalysisLocation,
  isRenewalAnalysisLocation,
  RENEWAL_ANALYSIS_PATH,
} from '../../../shared/renewal-analysis';

const detailTitles = [
  ['/customers/new', 'Yeni müşteri'],
  ['/customers/*', 'Müşteri profili'],
  ['/policies/new', 'Yeni poliçe'],
  ['/policies/:id/edit', 'Poliçeyi düzenle'],
  ['/policies/:id/*', 'Poliçe detayı'],
  [RENEWAL_ANALYSIS_PATH, 'Yenileme Analizi'],
  ['/renewals/:id', 'Yenileme detayı'],
  ['/today-work/*', 'Takip listesi'],
  ['/tasks/:taskId', 'Görev detayı'],
  ['/sales-cases/:caseId', 'Teklif çalışması'],
  ['/account/password', 'Şifremi değiştir'],
  [AGENCY_OPERATIONS_PATH, 'Sistem Durumu'],
] as const;
export function AppShell({
  session,
  busy,
  onReauth,
  onLogout,
  children,
}: {
  session: AuthSessionDto;
  busy: boolean;
  onReauth: () => void;
  onLogout: () => void;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const location = useLocation();
  const navigationType = useNavigationType();
  const queueReturn = useFollowupQueueReturn();
  const currentSection = workspaceSection(location.pathname);
  const origin =
    currentSection === '/renewals'
      ? location.state?.renewalList
      : currentSection === '/policies'
        ? location.state?.policyList
        : currentSection === '/customers' &&
            isRecoveryAnalysisLocation(location.state?.analysisCustomerList)
          ? location.state.analysisCustomerList
          : undefined;
  const fromAnalysis =
    (currentSection === '/renewals' && isRenewalAnalysisLocation(origin)) ||
    (currentSection === '/customers' && isRecoveryAnalysisLocation(origin));
  const sectionLabel = fromAnalysis
    ? 'Yenileme Analizi'
    : navigation.find((item) => item.path === currentSection)?.label;
  const detail =
    currentSection !== location.pathname
      ? detailTitles.find(([pattern]) => matchPath(pattern, location.pathname))?.[1]
      : undefined;
  const position = location.state?.listPositionKey;
  const parentPath =
    typeof origin === 'string' &&
    currentSection &&
    (origin === currentSection ||
      origin.startsWith(currentSection + '?') ||
      (fromAnalysis && isRenewalAnalysisLocation(origin)))
      ? origin
      : currentSection;
  const queueParent = queueReturn?.to.split('?')[0] === currentSection ? queueReturn : undefined;
  const closeDrawer = () => {
    setMobileOpen(false);
    toggleRef.current?.focus();
  };
  const focusPage = useEffectEvent(() => {
    mainRef.current?.focus({ preventScroll: true });
    if (navigationType !== 'POP') {
      scrollWorkspace(0);
    }
  });
  useEffect(() => {
    // A capture-phase page guard intentionally prevents the sidebar link's
    // onClick. Close the drawer explicitly without navigating or moving focus
    // away from the page's decision / unresolved-operation notice.
    const attention = () => setMobileOpen(false);
    document.addEventListener('mayi-navigation-attention', attention);
    return () => document.removeEventListener('mayi-navigation-attention', attention);
  }, []);
  useEffect(() => {
    document.title = `${detail ?? sectionLabel ?? 'Sayfa bulunamadı'} · Mayı Sigorta`;
    focusPage();
  }, [location.pathname, detail, sectionLabel]);
  useEffect(() => {
    if (!mobileOpen) return;
    const mobile = typeof matchMedia === 'function' ? matchMedia('(max-width: 900px)') : undefined;
    const resize = () => {
      if (mobile && !mobile.matches) setMobileOpen(false);
    };
    mobile?.addEventListener('change', resize);
    sidebarRef.current?.querySelector('a')?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        setMobileOpen(false);
        toggleRef.current?.focus();
      }
      if (event.key === 'Tab' && mobile?.matches) {
        const controls = Array.from(
          sidebarRef.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)') ?? [],
        ).filter((el) => el.getClientRects().length > 0);
        const first = controls[0],
          last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('keydown', close);
      mobile?.removeEventListener('change', resize);
    };
  }, [mobileOpen]);
  return (
    <div className="app-shell" data-collapsed={collapsed} data-mobile-open={mobileOpen}>
      <a href="#main-content" className="skip-link">
        İçeriğe geç
      </a>
      {mobileOpen && <div className="sidebar-scrim" aria-hidden="true" onClick={closeDrawer} />}
      <Sidebar
        owner={session.isOwner}
        permissions={session.permissions}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        sidebarRef={sidebarRef}
        onCollapse={() => setCollapsed((value) => !value)}
        onClose={closeDrawer}
        account={
          <AccountMenu
            session={session}
            busy={busy}
            onReauth={() => {
              setMobileOpen(false);
              onReauth();
            }}
            onLogout={onLogout}
            onNavigate={() => setMobileOpen(false)}
          />
        }
      />
      <div className="app-body">
        <Header
          mobileOpen={mobileOpen}
          toggleRef={toggleRef}
          onToggle={() => setMobileOpen((value) => !value)}
          sectionPath={detail ? (queueParent?.to ?? parentPath) : undefined}
          sectionState={
            queueParent?.state ??
            (typeof position === 'string' ? { listPositionKey: position } : undefined)
          }
          detail={detail}
          section={
            location.pathname === '/account/password' ? 'Hesabım' : (sectionLabel ?? 'Panel')
          }
        />
        <ClientUpdateNotice />
        <main id="main-content" ref={mainRef} tabIndex={-1} className="app-main">
          <AccessProvider
            activeSession={session.state === 'NORMAL'}
            documentsEnabled={session.documentsEnabled === true}
            owner={session.isOwner}
            permissions={session.permissions ?? null}
          >
            <PageContainer>{children}</PageContainer>
          </AccessProvider>
        </main>
      </div>
    </div>
  );
}
