import { submitVoiceText } from './submit';
import { VoiceTurnError } from '@leaf/voice-text-bridge';

describe('voice native submission', () => {
  it('uses an exact request identity and excludes staged composer context', () => {
    const ask = jest.fn();
    submitVoiceText(ask, 'spoken text', 'conversation', 'request');
    expect(ask).toHaveBeenCalledWith(
      { text: 'spoken text', conversationId: 'conversation' },
      {
        overrideClientRequestId: 'request',
        overrideFiles: [],
        overrideManualSkills: [],
        overrideQuotes: [],
      },
    );
  });

  it.each([
    [' ', 'conversation', 'request'],
    ['text', ' ', 'request'],
    ['text', 'conversation', ' '],
  ])(
    'rejects missing transcript or identity without calling native send',
    (text, convo, request) => {
      const ask = jest.fn();
      expect(() => submitVoiceText(ask, text, convo, request)).toThrow('VOICE_SUBMISSION_INVALID');
      expect(ask).not.toHaveBeenCalled();
    },
  );

  it('does not treat native refusal as successful admission', () => {
    expect(() => submitVoiceText(() => false, 'text', 'conversation', 'request')).toThrow(
      'VOICE_SUBMISSION_REFUSED',
    );
  });
  it('identifies native refusal as an exact turn failure, not a session failure', () => {
    try {
      submitVoiceText(() => false, 'text', 'conversation', 'request');
      throw new Error('Expected refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(VoiceTurnError);
      expect(error).toMatchObject({ message: 'VOICE_SUBMISSION_REFUSED', requestId: 'request' });
    }
  });
});
