import { ArrowLeft } from 'lucide-react';
import { Link, type LinkProps } from 'react-router';
import { Button } from '../ui/button';

export function BackLink({ children, to, state }: Pick<LinkProps, 'children' | 'to' | 'state'>) {
  return (
    <Button asChild variant="outline">
      <Link className="page-back-link" to={to} state={state}>
        <ArrowLeft aria-hidden="true" />
        {children}
      </Link>
    </Button>
  );
}
