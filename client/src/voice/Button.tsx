import { AudioLines } from 'lucide-react';
import { IconButton } from '@librechat/client';
import { isVoiceRecordingTestConversation } from './mode';
import { useVoiceAudioLevel } from './audioLevel';
import { useNaturalVoice } from './Provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export function NaturalVoiceWaveform({
  active,
  listening,
  conversationId,
}: {
  active: boolean;
  listening: boolean;
  conversationId?: string | null;
}) {
  const level = useVoiceAudioLevel();
  if (!active) return null;
  const baseHeights = [4, 7, 10, 7, 4];
  const recordingTest = isVoiceRecordingTestConversation(conversationId);
  const waveformColor = recordingTest ? 'text-status-info' : 'text-status-error';

  return (
    <div
      className={cn(
        'flex h-5 w-10 items-center justify-center gap-1',
        listening ? 'text-status-success' : waveformColor,
        !recordingTest && !listening && 'motion-safe:animate-pulse',
      )}
      aria-hidden="true"
      data-testid="natural-voice-waveform"
    >
      {baseHeights.map((height, index) => (
        <span
          key={index}
          className={cn(
            'w-1 rounded-full bg-current',
            recordingTest && listening && 'motion-safe:animate-bounce',
            recordingTest && listening && (index === 1 || index === 3) && 'motion-safe:delay-75',
            recordingTest && listening && index === 2 && 'motion-safe:delay-150',
          )}
          style={{ height: `${Math.max(2, Math.round(height * (0.45 + level * 1.4)))}px` }}
        />
      ))}
    </div>
  );
}

export default function NaturalVoiceButton({ conversationId }: { conversationId?: string | null }) {
  const voice = useNaturalVoice();
  const localize = useLocalize();
  if (!voice || (!voice.active && !voice.available)) return null;
  const label = localize(voice.active ? 'com_ui_voice_end' : 'com_ui_voice_start');
  const recordingTest = isVoiceRecordingTestConversation(conversationId);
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
      title={voice.active ? voice.status : undefined}
    >
      <AudioLines className={cn('icon-lg', iconState)} aria-hidden="true" />
    </IconButton>
  );
}
