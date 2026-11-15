import type { ChatEvent, ChatTransport, ChatTransportOptions } from 'librechat-data-provider';
import type { Transport } from './contract';

/** Observe the same stream frames as the existing chat handler without consuming its queues. */
export function observePaneTransport(
  transport: Transport,
  observe: (event: ChatEvent) => void,
): Transport {
  const wrapOptions = (options: ChatTransportOptions): ChatTransportOptions => ({
    ...options,
    onEvent: (event) => {
      options.onEvent(event);
      observe(event);
    },
  });
  return {
    ...transport,
    stream: (auth): ChatTransport => {
      const stream = transport.stream(auth);
      return {
        send: (request, options) => stream.send(request, wrapOptions(options)),
        reconnectToStream: (request, options) =>
          stream.reconnectToStream(request, wrapOptions(options)),
      };
    },
  };
}
