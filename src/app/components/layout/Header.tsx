import { ChevronRight, Menu } from 'lucide-react';
import type { RefObject } from 'react';
import { Button } from '../ui/button';
export function Header({
  mobileOpen,
  toggleRef,
  onToggle,
  section,
}: {
  mobileOpen: boolean;
  toggleRef: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  section: string;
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
        <span className="header-workspace" aria-label="Bulunduğunuz bölüm">
          <span>Çalışma alanı</span>
          <ChevronRight size={14} aria-hidden="true" />
          <strong>{section}</strong>
        </span>
      </div>
    </header>
  );
}
