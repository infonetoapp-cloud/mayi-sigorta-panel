export const linkedInteractionNoteSuffix = ':note';

/** A note saved with a result remains a separate NOTE event in storage. */
export function linkedInteractionNoteId(interactionId: string) {
  return interactionId + linkedInteractionNoteSuffix;
}
