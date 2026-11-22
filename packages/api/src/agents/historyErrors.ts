/** Keep failure records in storage and on screen, but out of subsequent model input. */
export function selectModelHistory<
  T extends {
    error?: boolean | null;
    isCreatedByUser?: boolean | null;
    socialDelivery?: { kind?: string } | null;
  },
>(messages: T[]): T[] {
  return messages.filter(
    (message) =>
      message.socialDelivery?.kind !== 'openim' &&
      (message.error !== true || message.isCreatedByUser === true),
  );
}
