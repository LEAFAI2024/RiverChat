import { getComposerActionState } from '../actions';

const base = {
  hasDraft: false,
  hasVoiceAccess: true,
  voiceAvailable: true,
  voiceActive: false,
  voiceBusy: false,
  isSubmitting: false,
  composerLocked: false,
  speechEnabled: true,
  dictationBusy: false,
};

describe('composer voice and send controls', () => {
  it('shows native recording and Live Voice only for an empty idle draft', () => {
    expect(getComposerActionState(base)).toEqual({
      showVoiceStart: true,
      showVoiceUnavailable: false,
      showSend: false,
      showNativeMic: true,
    });
  });

  it('replaces idle voice controls with send when text or attachments are staged', () => {
    expect(getComposerActionState({ ...base, hasDraft: true })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: false,
      showSend: true,
      showNativeMic: false,
    });
  });

  it('keeps dictation controls available while the user edits the recognized draft', () => {
    expect(getComposerActionState({ ...base, hasDraft: true, dictationBusy: true })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: false,
      showSend: true,
      showNativeMic: true,
    });
  });

  it('keeps the active Live Voice end control separate from a text or file send', () => {
    expect(getComposerActionState({ ...base, voiceActive: true, hasDraft: true })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: false,
      showSend: true,
      showNativeMic: false,
    });
  });

  it('does not expose a start control while the active call has an empty composer', () => {
    expect(getComposerActionState({ ...base, voiceActive: true })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: false,
      showSend: false,
      showNativeMic: false,
    });
  });

  it('does not hide the ordinary send control when voice permission is denied', () => {
    expect(getComposerActionState({ ...base, hasVoiceAccess: false })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: false,
      showSend: true,
      showNativeMic: true,
    });
  });

  it('keeps a disabled Live Voice control visible when authorized but its context is unavailable', () => {
    expect(getComposerActionState({ ...base, voiceAvailable: false })).toEqual({
      showVoiceStart: false,
      showVoiceUnavailable: true,
      showSend: false,
      showNativeMic: true,
    });
  });
});
