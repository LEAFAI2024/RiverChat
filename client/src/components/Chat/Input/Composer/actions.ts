export function getComposerActionState({
  hasDraft,
  hasVoiceAccess,
  voiceAvailable,
  voiceActive,
  voiceBusy,
  isSubmitting,
  composerLocked,
  speechEnabled,
  dictationBusy,
}: {
  hasDraft: boolean;
  hasVoiceAccess: boolean;
  voiceAvailable: boolean;
  voiceActive: boolean;
  voiceBusy: boolean;
  isSubmitting: boolean;
  composerLocked: boolean;
  speechEnabled: boolean;
  dictationBusy: boolean;
}) {
  const showVoiceStart =
    hasVoiceAccess &&
    voiceAvailable &&
    !voiceActive &&
    !voiceBusy &&
    !hasDraft &&
    !isSubmitting &&
    !composerLocked;
  const showVoiceUnavailable =
    hasVoiceAccess &&
    !voiceAvailable &&
    !voiceActive &&
    !voiceBusy &&
    !hasDraft &&
    !isSubmitting &&
    !composerLocked;

  return {
    showVoiceStart,
    showVoiceUnavailable,
    showSend: hasDraft || (!voiceActive && !showVoiceStart && !showVoiceUnavailable),
    showNativeMic: speechEnabled && !voiceActive && (!hasDraft || dictationBusy),
  };
}
