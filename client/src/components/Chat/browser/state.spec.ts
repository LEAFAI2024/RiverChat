import { createStore } from 'jotai';
import { browserViewerConversationAtom, browserViewerStateAtom } from './state';

describe('browserViewerConversationAtom', () => {
  it('preserves a Browser run while a new conversation receives its id', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-1' });

    store.set(browserViewerConversationAtom, 'conversation-1');

    expect(store.get(browserViewerStateAtom)).toEqual({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      hidden: false,
    });
  });

  it('clears a run when switching between existing conversations', () => {
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'conversation-1', browserRunId: 'run-1' });

    store.set(browserViewerConversationAtom, 'conversation-2');

    expect(store.get(browserViewerStateAtom)).toEqual({ conversationId: 'conversation-2', hidden: false });
  });
});
