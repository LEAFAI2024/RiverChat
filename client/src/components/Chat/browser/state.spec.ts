import { createStore } from 'jotai';
import { browserViewerConversationAtom, browserViewerStateAtom } from './state';

describe('browserViewerConversationAtom', () => {
  it('restores the same run when the user opens a hidden browser', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      openFailed: true,
      previousUnconfirmedRun: {
        runId: 'previous-run',
        userId: 'user-1',
        authSessionScope: 1,
        conversationId: 'conversation-1',
      },
    });
    store.set(browserViewerConversationAtom, null);
    expect(store.get(browserViewerConversationAtom)).toBeNull();
    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      openFailed: true,
      previousUnconfirmedRun: {
        runId: 'previous-run',
        userId: 'user-1',
        authSessionScope: 1,
        conversationId: 'conversation-1',
      },
      hidden: true,
    });
    store.set(browserViewerConversationAtom, 'conversation-1');
    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      startOnOpen: true,
      openFailed: true,
      previousUnconfirmedRun: {
        runId: 'previous-run',
        userId: 'user-1',
        authSessionScope: 1,
        conversationId: 'conversation-1',
      },
      hidden: false,
    });
  });

  it('preserves a Browser run while a new conversation receives its id', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-1' });

    store.set(browserViewerConversationAtom, 'conversation-1');

    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      startOnOpen: true,
      hidden: false,
    });
  });

  it('preserves exact close ownership when explicitly reopening a draft run', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'new',
      browserRunId: 'run-1',
      closingRunId: 'run-1',
    });

    store.set(browserViewerConversationAtom, 'conversation-1');

    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      closingRunId: 'run-1',
      startOnOpen: true,
      hidden: false,
    });
  });

  it('clears a run when switching between existing conversations', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      previousUnconfirmedRun: {
        runId: 'previous-run',
        userId: 'user-1',
        authSessionScope: 1,
        conversationId: 'conversation-1',
      },
    });

    store.set(browserViewerConversationAtom, 'conversation-2');

    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-2',
      startOnOpen: true,
      hidden: false,
    });
  });
});
