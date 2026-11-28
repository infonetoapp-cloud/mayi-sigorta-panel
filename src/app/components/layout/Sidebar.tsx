import { Link, useLocation } from 'react-router';
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import type { RefObject, ReactNode } from 'react';
import { Button } from '../ui/button';
import { warmWorkspacePage } from '../../workspace-page-imports';
import { navigation, workspaceSection } from './navigation';

export function Sidebar({
  owner,
  collapsed,
  mobileOpen,
  onCollapse,
  onClose,
  sidebarRef,
  account,
}: {
  owner: boolean;
  collapsed: boolean;
  mobileOpen: boolean;
  onCollapse: () => void;
  onClose: () => void;
  sidebarRef: RefObject<HTMLElement | null>;
  account?: ReactNode;
}) {
  const route = useLocation();
  const currentSection = workspaceSection(route.pathname, route.state?.fromOverview === true);
  const link = (item: (typeof navigation)[number]) => (
    <Link
      key={item.path}
      to={item.path}
      aria-current={currentSection === item.path ? 'page' : undefined}
      aria-label={item.label}
      title={collapsed ? item.label : undefined}
      onClick={onClose}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') warmWorkspacePage(item.path);
      }}
      onFocus={() => warmWorkspacePage(item.path)}
      className={`sidebar-link${currentSection === item.path ? ' sidebar-link-active' : ''}`}
    >
      <item.icon size={19} aria-hidden="true" />
      <span className="sidebar-label">{item.label}</span>
    </Link>
  );
  return (
    <aside
      id="app-sidebar"
      ref={sidebarRef}
      className="app-sidebar"
      data-collapsed={collapsed}
      data-mobile-open={mobileOpen}
      aria-label="Çalışma alanı menüsü"
    >
      <div className="sidebar-brand">
        <img
          className="sidebar-brand-wordmark"
          src="/brand/mayi-logo-footer-white.png"
          alt="Mayı Sigorta"
          width={420}
          height={175}
        />
        <img
          className="sidebar-brand-mark"
          src="/brand/favicon-32x32.png"
          alt="Mayı Sigorta"
          width={32}
          height={32}
        />
        <Button
          className="mobile-only"
          variant="ghost"
          size="icon"
          aria-label="Menüyü kapat"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <nav aria-label="Ana menü">
        {navigation
          .filter((item) => owner || !item.ownerOnly)
          .map((item) =>
            item.path === '/catalogs' ? (
              <div className="sidebar-management" key={item.path}>
                {link(item)}
              </div>
            ) : (
              link(item)
            ),
          )}
      </nav>
      <div className="sidebar-footer">
        <Button
          variant="ghost"
          className="sidebar-collapse"
          aria-controls="app-sidebar"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Menüyü genişlet' : 'Menüyü daralt'}
          title={collapsed ? 'Menüyü genişlet' : undefined}
          onClick={onCollapse}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          <span className="sidebar-label">Menüyü daralt</span>
        </Button>
        {account}
      </div>
    </aside>
  );
}
