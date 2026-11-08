import { atom } from 'jotai';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import { isLeafSessionCurrent } from '~/data-provider/Leaf/session';

type EmailIntent = LeafSessionLifetime & { index: number; draftToken: symbol };

export const emailIntentAtom = atom<EmailIntent | null>(null);

export function matchesEmailIntent(
  intent: EmailIntent | null,
  userId: string | undefined,
  index: number,
  draftToken: symbol,
): boolean {
  return (
    !!intent &&
    intent.accountId === userId &&
    intent.index === index &&
    intent.draftToken === draftToken &&
    isLeafSessionCurrent(intent)
  );
}
