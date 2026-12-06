import { QueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { commitMessageSnapshot, reconcileMessageSnapshot } from '../cache';

const message = (messageId: string): TMessage => ({ messageId }) as TMessage;

describe('reconcileMessageSnapshot', () => {
  it('preserves messages committed after the stream base exactly once', () => {
    const base = [message('earlier-user'), message('earlier-response')];
    const request = message('stream-user');
    const placeholder = message('stream-placeholder');
    const inbound = message('inbound-agent-response');
    const next = [...base, request, message('final-response')];

    expect(
      reconcileMessageSnapshot(
        base,
        [...base, request, placeholder, inbound],
        next,
        placeholder.messageId,
      ),
    ).toEqual([...next, inbound]);
  });

  it('does not restore messages intentionally removed by the next snapshot', () => {
    const base = [message('removed-user'), message('removed-response')];
    const next = [message('replacement-user'), message('replacement-response')];

    expect(reconcileMessageSnapshot(base, base, next)).toBe(next);
  });

  it('does not duplicate a concurrent message already present in the new snapshot', () => {
    const base = [message('user')];
    const inbound = message('inbound');
    const next = [message('user'), inbound];

    expect(reconcileMessageSnapshot(base, [...base, inbound], next)).toBe(next);
  });
});

describe('commitMessageSnapshot', () => {
  it('writes only to the submission conversation and keeps concurrent arrivals', () => {
    const queryClient = new QueryClient();
    const base = [message('existing')];
    const inbound = message('inbound');
    const otherConversation = [message('other')];
    queryClient.setQueryData([QueryKeys.messages, 'convo-1'], [...base, inbound]);
    queryClient.setQueryData([QueryKeys.messages, 'convo-2'], otherConversation);

    commitMessageSnapshot(
      queryClient,
      { conversationId: 'convo-1', baseMessages: base, ephemeralMessageId: 'placeholder' },
      [...base, message('response')],
    );

    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-1'])).toEqual([
      ...base,
      message('response'),
      inbound,
    ]);
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-2'])).toBe(otherConversation);
  });
});
