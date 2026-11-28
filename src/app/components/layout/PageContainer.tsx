import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
export function PageHeader({
  title,
  description,
  action,
  status,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  status?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <div className="page-title-row">
          <h1 tabIndex={-1} data-page-title>
            {title}
          </h1>
          {status}
        </div>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}
export function PageContainer({ children }: { children: ReactNode }) {
  return <div className="page-container">{children}</div>;
}

export function WorkspaceFeedback({
  icon: Icon,
  title,
  description,
  children,
  nested = false,
  alert = false,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
  nested?: boolean;
  alert?: boolean;
}) {
  const Heading = nested ? 'h2' : 'h1';
  return (
    <section className="workspace-feedback" role={alert ? 'alert' : undefined}>
      <span aria-hidden="true">
        <Icon size={25} />
      </span>
      <Heading tabIndex={nested ? undefined : -1} data-page-title={nested ? undefined : ''}>
        {title}
      </Heading>
      <p>{description}</p>
      {children}
    </section>
  );
}
