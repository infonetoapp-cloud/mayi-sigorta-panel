import type { ReactNode, Ref } from 'react';
import { FileText } from 'lucide-react';
import { ReturnToRecords } from './OperationalNavigation';

export function RecordEditorPanel({
  context,
  children,
}: {
  context: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="record-editor-body">
      <div className="record-editor-columns">
        <aside className="record-editor-context" aria-label="İlgili kayıt">
          <strong>
            <FileText aria-hidden="true" size={17} /> İlgili kayıt
          </strong>
          {context}
        </aside>
        <div className="finance-editor">{children}</div>
      </div>
    </div>
  );
}

export function RecordEditorLayout({
  id,
  title,
  titleRef,
  back,
  onBack,
  locked,
  context,
  children,
}: {
  id: string;
  title: string;
  titleRef: Ref<HTMLHeadingElement>;
  back: string;
  onBack: () => void;
  locked: boolean;
  context: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="record-editor-view" aria-labelledby={id}>
      <ReturnToRecords onClick={onBack} disabled={locked}>
        {back}
      </ReturnToRecords>
      <h2 id={id} ref={titleRef} tabIndex={-1}>
        {title}
      </h2>
      <RecordEditorPanel context={context}>{children}</RecordEditorPanel>
    </section>
  );
}
