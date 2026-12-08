import { createStore } from 'jotai';
import { browserViewerConversationAtom, browserViewerStateAtom } from './state';

describe('browserViewerConversationAtom', () => {
  it('restores the same run and aggregate unknown marker when the user reopens a hidden browser', () => {
    const store = createStore();
    const marker = {
      hasUnconfirmed: true as const,
      latestRun: {
        runId: 'previous-run',
        identityScopeKey: 'identity-1',
        conversationId: 'conversation-1',
      },
    };
    store.set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
      openFailed: true,
      previousUnconfirmedRuns: marker,
    });
    store.set(browserViewerConversationAtom, null);
    expect(store.get(browserViewerConversationAtom)).toBeNull();
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
      openFailed: true,
      previousUnconfirmedRuns: marker,
      hidden: true,
    });

    store.set(browserViewerConversationAtom, 'conversation-1');
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
      startOnOpen: true,
      openFailed: true,
      previousUnconfirmedRuns: marker,
      hidden: false,
    });
  });

  it('preserves a Browser run while a new conversation receives its id', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'new',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
    });

    store.set(browserViewerConversationAtom, 'conversation-1');

    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
      startOnOpen: true,
      hidden: false,
    });
  });

  it('preserves exact close ownership when explicitly reopening a draft run', () => {
    const store = createStore();
    const closeOwner = {};
    store.set(browserViewerStateAtom, {
      conversationId: 'new',
      identityScopeKey: 'identity-1',
      operationOwner: closeOwner,
      browserRunId: 'run-1',
      closingRunId: 'run-1',
    });

    store.set(browserViewerConversationAtom, 'conversation-1');

    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      operationOwner: closeOwner,
      browserRunId: 'run-1',
      closingRunId: 'run-1',
      startOnOpen: true,
      hidden: false,
    });
  });

  it('does not carry a run or unknown marker to a different conversation', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      identityScopeKey: 'identity-1',
      browserRunId: 'run-1',
      previousUnconfirmedRuns: { hasUnconfirmed: true },
    });

    store.set(browserViewerConversationAtom, 'conversation-2');

    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'conversation-2',
      identityScopeKey: 'identity-1',
      startOnOpen: true,
      hidden: false,
    });
    expect(store.get(browserViewerStateAtom)?.browserRunId).toBeUndefined();
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns).toBeUndefined();
  });
});
