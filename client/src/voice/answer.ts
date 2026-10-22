const MAX_CHUNK_BYTES = 1024;
const PUNCTUATION = new Set([',', '，', '.', '。', '!', '?', '！', '？', ';', '；']);

function nextChunk(text: string, flushRemainder: boolean, encoder: TextEncoder): string {
  let bytes = 0;
  let lastPunctuation = 0;
  let safeBoundary = 0;
  for (const character of text) {
    const size = encoder.encode(character).length;
    if (bytes + size > MAX_CHUNK_BYTES)
      return text.slice(0, lastPunctuation || safeBoundary || character.length);
    bytes += size;
    safeBoundary += character.length;
    if (PUNCTUATION.has(character)) {
      lastPunctuation = safeBoundary;
      return text.slice(0, safeBoundary);
    }
  }
  return flushRemainder && text ? text.slice(0, safeBoundary) : '';
}

/** One instance per verified main-answer part; deliver at clause boundaries, not token boundaries. */
export function createAnswerForwarder(send: (text: string) => Promise<void>) {
  let forwarded = '';
  let closed = false;
  let tail: Promise<void> = Promise.resolve();
  let sending = false;
  let flushRemainder = false;
  let submitted = '';
  const encoder = new TextEncoder();

  const start = () => {
    if (sending || closed || submitted === forwarded) return tail;
    if (!nextChunk(submitted.slice(forwarded.length), flushRemainder, encoder)) return tail;
    sending = true;
    tail = Promise.resolve().then(async () => {
      try {
        while (submitted.length > forwarded.length) {
          if (closed) throw new Error('VOICE_ANSWER_CLOSED');
          const chunk = nextChunk(submitted.slice(forwarded.length), flushRemainder, encoder);
          if (!chunk) break;
          await send(chunk);
          if (closed) throw new Error('VOICE_ANSWER_CLOSED');
          forwarded += chunk;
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
    return start();
  };

  const close = () => {
    closed = true;
  };
  const drain = async () => {
    flushRemainder = true;
    try {
      await start();
      await tail;
    } finally {
      flushRemainder = false;
    }
  };
  const hasDelivered = () => forwarded.length > 0;
  return { append, close, drain, hasDelivered };
}
