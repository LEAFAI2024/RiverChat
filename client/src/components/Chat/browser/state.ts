import { atom } from 'jotai';
import { Constants } from 'librechat-data-provider';

// Keep the status union readable; the repository ESLint Prettier rule uses a wider print width.
// prettier-ignore
export type BrowserViewerIndicatorStatus =
  | 'idle'
  | 'loading'
  | 'connecting'
  | 'connected'
  | 'session-open'
  | 'working'
  | 'ending'
  | 'error'
  | 'ended';

export type BrowserUnconfirmedRuns = {
  hasUnconfirmed: true;
  latestRun?: {
    runId: string;
    identityScopeKey: string;
    conversationId: string;
  };
};

export type BrowserViewerState = {
  conversationId: string;
  /** The authenticated lifetime that owns this in-memory viewer state. */
  identityScopeKey?: string;
  /** Unique owner for the current async Browser operation. */
  operationOwner?: object;
  browserRunId?: string;
  /** A close request owns this exact run until it is removed or replaced. */
  closingRunId?: string;
  /** Bounded UI fact; latestRun is an exact reference, not a history or close receipt. */
  previousUnconfirmedRuns?: BrowserUnconfirmedRuns;
  hidden?: boolean;
  /** The assistant generation whose Browser tool activity opened this panel. */
  autoOpenedGenerationAt?: number;
  /** Current panel health, mirrored here for the global Browser navigation icon. */
  indicatorStatus?: BrowserViewerIndicatorStatus;
  /** One-shot permission to create a Browser session after an explicit viewer open. */
  startOnOpen?: boolean;
  initialNavigationFailed?: boolean;
  openFailed?: boolean;
};

/** The active chat-hosted Browser panel. */
export const browserViewerStateAtom = atom<BrowserViewerState | null>(null);

/** Changes only when a user explicitly opens the viewer. */
export const browserViewerOpenRevisionAtom = atom(0);

/** Shows the chat-hosted Browser workspace over the current app route without changing its URL. */
export const browserWorkspaceOpenAtom = atom(false);

/** Compatibility selector for callers that only need to open or close the panel. */
export const browserViewerConversationAtom = atom(
  (get) => {
    const current = get(browserViewerStateAtom);
    return current?.hidden ? null : (current?.conversationId ?? null);
  },
  (get, set, conversationId: string | null) => {
    if (conversationId === null) {
      const current = get(browserViewerStateAtom);
      if (current)
        set(browserViewerStateAtom, {
          ...current,
          hidden: true,
        });
      return;
    }
    set(browserViewerOpenRevisionAtom, get(browserViewerOpenRevisionAtom) + 1);
    const current = get(browserViewerStateAtom);
    const shouldPreserveRun =
      current?.browserRunId &&
      (current.conversationId === conversationId || current.conversationId === Constants.NEW_CONVO);
    const shouldPreserveUnconfirmedRun =
      current?.previousUnconfirmedRuns &&
      (current.conversationId === conversationId || current.conversationId === Constants.NEW_CONVO);
    const shouldPreserveOperation =
      current?.conversationId === conversationId || current?.conversationId === Constants.NEW_CONVO;
    set(browserViewerStateAtom, {
      conversationId,
      identityScopeKey: current?.identityScopeKey,
      operationOwner: shouldPreserveOperation ? current?.operationOwner : {},
      startOnOpen: true,
      ...(shouldPreserveRun && {
        browserRunId: current.browserRunId,
        ...(current.closingRunId === current.browserRunId && {
          closingRunId: current.closingRunId,
        }),
        initialNavigationFailed: current.initialNavigationFailed,
        openFailed: current.openFailed,
      }),
      ...(shouldPreserveUnconfirmedRun && {
        previousUnconfirmedRuns: current.previousUnconfirmedRuns,
      }),
      hidden: false,
    });
  },
);
