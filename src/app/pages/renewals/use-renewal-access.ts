import { useCan } from '../../access';

// Record scope and the current task are checked again on the server.
export function useRenewalAccess() {
  const renew = useCan('renewal.close_won');
  const lost = useCan('renewal.close_lost');
  const note = useCan('interaction.create');
  const followup = useCan('task.update');
  const reopen = useCan('renewal.reopen');
  const readQuotes = useCan('quote.read');
  const editQuotes = useCan('quote.manage');
  return { renew, lost, note, followup, reopen, readQuotes, editQuotes };
}
