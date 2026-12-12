// A navigation hint only. Recheck the active insurer in the destination catalog.
// Keep the customer number and the rest of the registration out of browser history.
export function registrationInsurer(
  state: unknown,
  customerId: string,
  destination: 'policy' | 'offer',
): string | undefined {
  if (!state || typeof state !== 'object' || !('registration' in state)) return;
  const source = state.registration;
  if (
    source &&
    typeof source === 'object' &&
    'customerId' in source &&
    source.customerId === customerId &&
    'destination' in source &&
    source.destination === destination &&
    'insurerId' in source &&
    typeof source.insurerId === 'string' &&
    source.insurerId
  )
    return source.insurerId;
}
