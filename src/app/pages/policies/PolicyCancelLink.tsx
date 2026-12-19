import type { MouseEventHandler } from 'react';
import { Link } from 'react-router';
import { istanbulToday } from '../../../shared/customer-profile';
import { validCancellationPeriod } from '../../../shared/policy-cancellation';
import { Button } from '../../components/ui/button';

export function PolicyCancelLink({
  policy,
  state,
  remember,
  target,
}: {
  policy: {
    id: string;
    policyNumber: string;
    status: string;
    archivedAt?: string | null;
    startDate: string;
    endDate: string;
  };
  state: unknown;
  remember?: MouseEventHandler<HTMLAnchorElement>;
  target?: string;
}) {
  if (
    policy.status !== 'ACTIVE' ||
    policy.archivedAt ||
    policy.startDate > istanbulToday() ||
    !validCancellationPeriod(policy.startDate, policy.endDate)
  )
    return null;
  return (
    <Button asChild variant="outline" size="sm" className="policy-cancel-link">
      <Link
        to={'/policies/' + encodeURIComponent(policy.id) + '?section=cancel'}
        aria-label={'İptal et · ' + policy.policyNumber}
        state={state}
        data-list-return-target={target}
        onClick={remember}
      >
        İptal et
      </Link>
    </Button>
  );
}
