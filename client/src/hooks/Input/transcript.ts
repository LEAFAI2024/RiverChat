type Transcript = { finalTranscript: string; interimTranscript: string };
type ResultEvent = Event & { results: SpeechRecognitionResultList };

const CJK_CHARACTER = /[\u2E80-\u2FFF\u3000-\u30FF\u3100-\u31FF\u3400-\u9FFF\uF900-\uFAFF]/u;

export function joinTranscript(first: string, second: string): string {
  const left = first.trim();
  const right = second.trim();
  if (!left) return right;
  if (!right) return left;
  const noSpace =
    CJK_CHARACTER.test(left.slice(-1)) ||
    CJK_CHARACTER.test(right.slice(0, 1)) ||
    /^[\p{P}\p{S}]/u.test(right);
  return `${left}${noSpace ? '' : ' '}${right}`;
}

/** Web Speech sends the complete result list for one native session. Rebuild
 * that session rather than appending each event, then retain final results at end. */
export function createTranscriptCollector() {
  let previousSessions = '';
  let sessionFinal = '';
  return {
    read(event: Event): Transcript {
      // This listener is registered only for the native recognizer's result event.
      const { results } = event as ResultEvent;
      let finalTranscript = '';
      let interimTranscript = '';
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        if (result.isFinal) {
          finalTranscript = joinTranscript(finalTranscript, result[0].transcript);
        } else {
          interimTranscript = joinTranscript(interimTranscript, result[0].transcript);
        }
      }
      sessionFinal = finalTranscript;
      return { finalTranscript: joinTranscript(previousSessions, sessionFinal), interimTranscript };
    },
    end() {
      previousSessions = joinTranscript(previousSessions, sessionFinal);
      sessionFinal = '';
    },
    reset() {
      previousSessions = '';
      sessionFinal = '';
    },
  };
}
