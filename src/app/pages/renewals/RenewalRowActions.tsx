import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Ellipsis } from 'lucide-react';
import { Link } from 'react-router';
import { useRenewalAccess } from './use-renewal-access';
import { Button } from '../../components/ui/button';

const actions = [
  ['renew', 'Poliçeyi yenile'],
  ['followup', 'Daha sonra ara'],
  ['note', 'Not ekle'],
  ['lost', 'Yenilenmedi olarak kaydet'],
] as const;

export function RenewalRowActions({
  renewalId,
  renewalStartsLabel,
  detailState,
  rememberPosition,
}: {
  renewalId: string;
  renewalStartsLabel?: string;
  detailState: { renewalList: string; listPositionKey: string };
  rememberPosition: (event: MouseEvent<HTMLElement>, anchor?: HTMLElement) => void;
}) {
  const allowed = useRenewalAccess();
  const visible = actions.filter(
    ([action]) => allowed[action] && (action !== 'renew' || !!renewalStartsLabel),
  );
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);
  const [open, setOpen] = useState(false);
  const nativePopover =
    typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

  useLayoutEffect(() => {
    const button = trigger.current;
    const menu = panel.current;
    if (!open || !button || !menu) return;
    if (nativePopover && !menu.matches(':popover-open')) menu.showPopover();

    const position = () => {
      const bounds = button.getBoundingClientRect();
      const gap = 6;
      const edge = 8;
      const below = innerHeight - bounds.bottom - gap - edge;
      const above = bounds.top - gap - edge;
      const opensAbove = menu.scrollHeight > below && above > below;
      menu.style.maxHeight = Math.max(0, opensAbove ? above : below) + 'px';
      menu.style.left =
        Math.max(
          edge,
          Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - edge),
        ) + 'px';
      menu.style.top =
        (opensAbove ? bounds.top - gap - menu.offsetHeight : bounds.bottom + gap) + 'px';
    };
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !button.contains(event.target) &&
        !menu.contains(event.target)
      )
        setOpen(false);
    };
    const dismissOnScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menu.contains(event.target)) setOpen(false);
    };
    position();
    if (focusFirst.current) menu.querySelector('a')?.focus({ preventScroll: true });
    addEventListener('resize', position);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('scroll', dismissOnScroll, true);
    return () => {
      removeEventListener('resize', position);
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('scroll', dismissOnScroll, true);
    };
  }, [nativePopover, open]);

  if (visible.length === 0) return null;
  return (
    <div
      className="renewal-row-actions"
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
    >
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        title="Diğer işlemler"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(event) => {
          focusFirst.current = event.detail === 0;
          setOpen(!open);
        }}
      >
        <span className="sr-only">İşlem</span>
        <Ellipsis size={18} aria-hidden="true" />
      </Button>
      {open && (
        <div
          id={id}
          ref={panel}
          className="renewal-row-actions-panel"
          popover={nativePopover ? 'auto' : undefined}
          onToggle={(event) => {
            if ((event.nativeEvent as ToggleEvent).newState === 'closed') setOpen(false);
          }}
        >
          {visible.map(([section, label]) =>
            section === 'renew' && renewalStartsLabel ? (
              <span key={section} className="renewal-row-unavailable" aria-disabled="true">
                Poliçeyi yenile · {renewalStartsLabel}
              </span>
            ) : (
              <Link
                key={section}
                to={'/renewals/' + encodeURIComponent(renewalId) + '?section=' + section}
                state={detailState}
                data-list-return-target={renewalId + ':' + section}
                onClick={(event) => {
                  rememberPosition(event, trigger.current ?? undefined);
                  setOpen(false);
                }}
              >
                {label}
              </Link>
            ),
          )}
        </div>
      )}
    </div>
  );
}
