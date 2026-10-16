import { VoiceTurnError } from '@leaf/voice-text-bridge';
import type { TAskFunction } from '~/common';

/** Submit a voice transcript without consuming the user's staged composer context. */
export function submitVoiceText(
  ask: TAskFunction,
  text: string,
  conversationId: string,
  clientRequestId: string,
) {
  if (!text.trim() || !conversationId.trim() || !clientRequestId.trim()) {
    throw new Error('VOICE_SUBMISSION_INVALID');
  }
  const result = ask(
    { text, conversationId },
    {
      overrideClientRequestId: clientRequestId,
      overrideFiles: [],
      overrideManualSkills: [],
      overrideQuotes: [],
    },
  );
  if (result === false) throw new VoiceTurnError('VOICE_SUBMISSION_REFUSED', clientRequestId);
}
