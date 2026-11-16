import { atom } from 'jotai';

/** The conversation whose authenticated Browser Viewer is open in the chat shell. */
export const browserViewerConversationAtom = atom<string | null>(null);
