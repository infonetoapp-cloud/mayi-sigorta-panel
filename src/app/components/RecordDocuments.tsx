import { lazy, Suspense, useId, useRef, useState } from 'react';
import { useDocumentAccess } from '../access';
import { Button } from './ui/button';

const Section = lazy(async () => ({
  default: (await import('./DocumentSection')).DocumentSection,
}));
const titles = { CUSTOMER: 'Müşteri', POLICY: 'Poliçe', QUOTE: 'Teklif' };
type Props = { ownerType: keyof typeof titles; ownerId: string; label: string; readOnly?: boolean };

export function RecordDocuments(props: Props) {
  const access = useDocumentAccess();
  if (!access.read) return null;
  return (
    <DocumentDialog
      key={[
        props.ownerType,
        props.ownerId,
        access.upload,
        access.identity,
        access.health,
        props.readOnly,
      ].join(':')}
      {...props}
      readOnly={props.readOnly || !access.upload}
    />
  );
}

function DocumentDialog({ ownerType, ownerId, label, readOnly }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const id = useId();
  const title = titles[ownerType] + ' belgeleri';
  return (
    <>
      <Button
        variant="outline"
        type="button"
        size="sm"
        aria-haspopup="dialog"
        aria-label={title + ' · ' + label}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        Belgeler
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={id}
        className="crm-record-dialog record-documents"
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        onClose={() => {
          setOpen(false);
          setPending(false);
        }}
      >
        <header>
          <h2 id={id}>
            {title} · {label}
          </h2>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => dialog.current?.close()}
          >
            Kapat
          </Button>
        </header>
        <div className="crm-record-content">
          {pending && (
            <p role="status">
              İşlem sonuçlanana kadar bu pencereyi açık tutun. Yükleme kesildiyse yeniden deneyin
              veya iptal edin.
            </p>
          )}
          {open && (
            <Suspense fallback={<p role="status">Belgeler yükleniyor…</p>}>
              <Section
                ownerType={ownerType}
                ownerId={ownerId}
                readOnly={readOnly}
                onPending={setPending}
              />
            </Suspense>
          )}
        </div>
      </dialog>
    </>
  );
}
