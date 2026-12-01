import { AudioLines } from 'lucide-react';
import { IconButton } from '@librechat/client';
import { isVoiceRecordingTestConversation } from './mode';
import { useVoiceAudioLevel } from './audioLevel';
import { useNaturalVoice } from './Provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function VoiceWaveformIcon({
  listening,
  recordingTest,
}: {
  listening: boolean;
  recordingTest: boolean;
}) {
  const level = useVoiceAudioLevel();
  const baseHeights = [4, 7, 10, 7, 4];
  return (
    <span
      className={cn(
        'flex size-5 items-center justify-center gap-0.5',
        recordingTest && !listening && 'text-status-info',
        recordingTest && listening && 'text-status-success motion-safe:animate-pulse',
        !recordingTest && 'text-text-on-status',
      )}
      aria-hidden="true"
      data-testid="natural-voice-waveform"
    >
      {baseHeights.map((height, index) => (
        <span
          key={index}
          className={cn(
            'w-0.5 rounded-full bg-current',
            listening && 'motion-safe:animate-bounce',
            listening && (index === 1 || index === 3) && 'motion-safe:delay-75',
            listening && index === 2 && 'motion-safe:delay-150',
          )}
          style={{ height: `${Math.max(4, Math.round(height * (0.65 + level)))}px` }}
        />
      ))}
    </span>
  );
}

export default function NaturalVoiceButton({ conversationId }: { conversationId?: string | null }) {
  const voice = useNaturalVoice();
  const localize = useLocalize();
  if (!voice) return null;
  let label: string;
  if (voice.retryAvailable) label = localize('com_ui_voice_reconnect');
  else if (voice.active) label = localize('com_ui_voice_end');
  else label = localize('com_ui_voice_start');
  let title: string | undefined;
  if (voice.active || voice.retryAvailable) title = voice.status;
  else if (!voice.available) {
    title = localize(voice.unavailableReason ?? 'com_ui_natural_voice_unavailable');
  }
  const recordingTest = isVoiceRecordingTestConversation(conversationId);
  let buttonVariant: 'voice-connecting' | 'voice-listening' | undefined;
  if (!recordingTest && voice.active) {
    buttonVariant = voice.listening ? 'voice-listening' : 'voice-connecting';
  }
  const iconState = cn(
    recordingTest &&
      voice.listening &&
      '!text-status-success text-text-primary motion-safe:animate-pulse',
    ((recordingTest && !voice.listening) || (!recordingTest && !voice.enabled)) &&
      'text-text-secondary',
  );
  return (
    <IconButton
      label={label}
      onClick={voice.toggleConversation}
      disabled={voice.busy || (!voice.active && !voice.available)}
      aria-label={label}
      aria-pressed={voice.listening}
      title={title}
      variant={buttonVariant}
    >
      {voice.active ? (
        <VoiceWaveformIcon listening={voice.listening} recordingTest={recordingTest} />
      ) : (
        <AudioLines className={cn('icon-lg', iconState)} aria-hidden="true" />
      )}
    </IconButton>
  );
}
