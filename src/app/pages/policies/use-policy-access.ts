import { useCan } from '../../access';
import type { PolicyDetailDto } from '../../../shared/types';

// These are UI hints only. The server still checks the record, scope and current grants.
export function usePolicyAccess(policy?: PolicyDetailDto) {
  const create = useCan('policy.create');
  const customer = useCan('customer.read');
  const update = useCan('policy.update');
  const assign = useCan('policy.assign');
  const readHealth = useCan('sensitive.health.read');
  const writeHealth = useCan('sensitive.health.write');
  const general = policy?.branch.dataClassification !== 'HEALTH';
  return {
    create: create && customer,
    update: update && (general || (readHealth && writeHealth)),
    assign: assign && (general || readHealth),
    customer,
  };
}
