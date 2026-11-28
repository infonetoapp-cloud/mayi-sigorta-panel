import { renewalStateLabels } from '../../../shared/renewal-browsing';
import type { RenewalStateCode } from '../../../shared/types';
import { RecordStatus } from '../../components/ui/record-status';

export function RenewalStatus({ state }: { state: RenewalStateCode }) {
  const tone =
    state === 'WON'
      ? 'success'
      : state === 'LOST' || state === 'VOIDED'
        ? 'danger'
        : state === 'CONTACT_PENDING' || state === 'AWAITING_RESPONSE'
          ? 'waiting'
          : 'neutral';
  return <RecordStatus tone={tone}>{renewalStateLabels[state]}</RecordStatus>;
}
