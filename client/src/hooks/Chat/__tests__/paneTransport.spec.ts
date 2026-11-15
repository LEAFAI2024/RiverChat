import type { ChatEvent, ChatTransportOptions } from 'librechat-data-provider';
import type { Transport } from '../contract';
import { observePaneTransport } from '../paneTransport';

it('delivers events to the original consumer and observer without replacing control operations', () => {
  const event: ChatEvent = { type: 'open' };
  const consumer = jest.fn();
  const observer = jest.fn();
  const send = jest.fn((_request, options: ChatTransportOptions) => options.onEvent(event));
  const reconnectToStream = jest.fn((_request, options: ChatTransportOptions) => {
    options.onEvent(event);
    return { closed: false };
  });
  const start = jest.fn();
  const base = { stream: () => ({ send, reconnectToStream }), start } as unknown as Transport;
  const observed = observePaneTransport(base, observer);
  const stream = observed.stream({ token: 'token' });
  const signal = new AbortController().signal;
  stream.send({ server: '/chat', payload: {} as never }, { signal, onEvent: consumer });
  const connection = stream.reconnectToStream({ url: '/stream' }, { signal, onEvent: consumer });
  expect(consumer).toHaveBeenCalledTimes(2);
  expect(observer).toHaveBeenCalledTimes(2);
  expect(connection.closed).toBe(false);
  expect(observed.start).toBe(start);
});
