import { ChevronRight, House, Menu } from 'lucide-react';
import type { RefObject } from 'react';
import { Link } from 'react-router';
import { Button } from '../ui/button';
import { RENEWALS_HOME } from './navigation';
export function Header({
  mobileOpen,
  toggleRef,
  onToggle,
  section,
  sectionPath,
  sectionState,
  detail,
}: {
  mobileOpen: boolean;
  toggleRef: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  section: string;
  sectionPath?: string;
  sectionState?: {
    listPositionKey: string;
    followupQueueOpen?: boolean;
    followupQueueRestoreKey?: string;
  };
  detail?: string;
}) {
  return (
    <header className="app-header">
      <div className="header-context">
        <Button
          ref={toggleRef}
          variant="ghost"
          size="icon"
          className="mobile-only"
          aria-label={mobileOpen ? 'Menüyü kapat' : 'Menüyü aç'}
          aria-controls="app-sidebar"
          aria-expanded={mobileOpen}
          onClick={onToggle}
        >
          <Menu />
        </Button>
        <img
          className="header-brand"
          src="/brand/mayi-logo-footer-white.png"
          alt="Mayı Sigorta"
          width={420}
          height={175}
        />
        <nav className="header-workspace" aria-label="Bulunduğunuz bölüm">
          <Link className="header-workspace-home" to={RENEWALS_HOME} aria-label="Çalışma alanı">
            <House size={15} aria-hidden="true" />
            <span>Çalışma alanı</span>
          </Link>
          <ChevronRight size={14} aria-hidden="true" />
          {sectionPath ? (
            <Link
              className="header-workspace-section"
              to={sectionPath}
              state={sectionState}
              aria-label={`${section} bölümüne dön`}
            >
              {section}
            </Link>
          ) : (
            <strong aria-current={detail ? undefined : 'location'}>{section}</strong>
          )}
          {detail && (
            <>
              <ChevronRight size={14} aria-hidden="true" />
              <strong className="header-workspace-detail" aria-current="location">
                {detail}
              </strong>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
