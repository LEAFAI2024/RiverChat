/** One instance per verified main-answer part; never feed recovery snapshots into it. */
export function createAnswerForwarder(send: (text: string) => Promise<void>) {
  let forwarded = '';
  let closed = false;
  let tail: Promise<void> = Promise.resolve();
  let sending = false;
  let deliveredChunks = 0;
  let submitted = '';
  const encoder = new TextEncoder();
  const append = (cumulative: string): Promise<void> => {
    if (closed) return Promise.reject(new Error('VOICE_ANSWER_CLOSED'));
    if (!cumulative.startsWith(submitted)) {
      closed = true;
      return Promise.reject(new Error('VOICE_ANSWER_REVISED'));
    }
    if (encoder.encode(cumulative).length > 65536) {
      closed = true;
      return Promise.reject(new Error('VOICE_ANSWER_LIMIT'));
    }
    submitted = cumulative;
    if (sending || submitted === forwarded) return tail;
    sending = true;
    tail = Promise.resolve().then(async () => {
      // Preserve the first text; after each ACK, read only the latest snapshot.
      try {
        let target = cumulative;
        while (target.length > forwarded.length) {
          if (closed) throw new Error('VOICE_ANSWER_CLOSED');
          let chunk = '';
          let bytes = 0;
          const flush = async () => {
            if (!chunk) return;
            if (closed) throw new Error('VOICE_ANSWER_CLOSED');
            if (deliveredChunks >= 1024) throw new Error('VOICE_ANSWER_LIMIT');
            await send(chunk);
            if (closed) throw new Error('VOICE_ANSWER_CLOSED');
            forwarded += chunk;
            deliveredChunks++;
            chunk = '';
            bytes = 0;
          };
          for (const character of target.slice(forwarded.length)) {
            const size = encoder.encode(character).length;
            if (bytes + size > 1024) await flush();
            chunk += character;
            bytes += size;
          }
          await flush();
          target = submitted;
        }
      } catch (error) {
        closed = true;
        throw error;
      } finally {
        sending = false;
      }
    });
    return tail;
  };

  const close = () => {
    closed = true;
  };
  const drain = () => tail;
  const hasDelivered = () => deliveredChunks > 0;
  return { append, close, drain, hasDelivered };
}
