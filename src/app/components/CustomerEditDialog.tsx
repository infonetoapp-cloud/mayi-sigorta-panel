import { X } from 'lucide-react';
import { Button } from './ui/button';
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

export function CustomerEditDialog({
  title,
  open = true,
  onDismiss,
  compact = false,
  closeLabel = 'Kapat',
  searchPanel = false,
  descriptionId,
  initialFocus,
  wide = false,
  children,
}: {
  title: string;
  open?: boolean;
  onDismiss?: () => void;
  compact?: boolean;
  closeLabel?: string;
  searchPanel?: boolean;
  descriptionId?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const nativeDialog = typeof HTMLDialogElement.prototype.showModal === 'function';

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open) return;
    const opener = document.activeElement;
    dialog?.showModal?.();
    return () => {
      const active = document.activeElement;
      dialog?.close?.();
      if (opener instanceof HTMLElement && (active === document.body || dialog?.contains(active))) {
        requestAnimationFrame(() => {
          if (opener.isConnected && !document.querySelector('.customer-edit-dialog[open]')) {
            opener.focus({ preventScroll: true });
          }
        });
      }
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) initialFocus?.current?.focus({ preventScroll: true });
  }, [open, initialFocus]);

  return (
    <dialog
      ref={ref}
      open={nativeDialog ? undefined : open}
      className="customer-edit-dialog"
      data-compact={compact ? '' : undefined}
      data-search-panel={searchPanel ? '' : undefined}
      data-wide={wide ? '' : undefined}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      closedby={onDismiss ? 'closerequest' : 'none'}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss?.();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        {onDismiss && (
          <Button variant="ghost" size="icon" onClick={onDismiss} aria-label={closeLabel}>
            <X aria-hidden="true" />
          </Button>
        )}
      </header>
      <div className="customer-edit-dialog-content">{children}</div>
    </dialog>
  );
}
