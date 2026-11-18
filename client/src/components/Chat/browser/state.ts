import { atom } from 'jotai';
import { Constants } from 'librechat-data-provider';

export type BrowserViewerState = {
  conversationId: string;
  browserRunId?: string;
  hidden?: boolean;
  initialNavigationFailed?: boolean;
};

/** The active chat-hosted Browser panel. */
export const browserViewerStateAtom = atom<BrowserViewerState | null>(null);

/** Shows the chat-hosted Browser workspace over the current app route without changing its URL. */
export const browserWorkspaceOpenAtom = atom(false);

/** Tool discovery must not undo an explicit Hide while the browser works in the background. */
export const browserViewerAutoOpenAtom = atom(null, (get, set, conversationId: string) => {
  const current = get(browserViewerStateAtom);
  if (current?.conversationId === conversationId) return;
  set(browserViewerConversationAtom, conversationId);
});

/** Compatibility selector for callers that only need to open or close the panel. */
export const browserViewerConversationAtom = atom(
  (get) => {
    const current = get(browserViewerStateAtom);
    return current?.hidden ? null : (current?.conversationId ?? null);
  },
  (get, set, conversationId: string | null) => {
    if (conversationId === null) {
      const current = get(browserViewerStateAtom);
      if (current) set(browserViewerStateAtom, { ...current, hidden: true });
      return;
    }
    const current = get(browserViewerStateAtom);
    const shouldPreserveRun =
      current?.browserRunId &&
      (current.conversationId === conversationId || current.conversationId === Constants.NEW_CONVO);
    set(browserViewerStateAtom, {
      conversationId,
      ...(shouldPreserveRun && {
        browserRunId: current.browserRunId,
        initialNavigationFailed: current.initialNavigationFailed,
      }),
      hidden: false,
    });
  },
);
