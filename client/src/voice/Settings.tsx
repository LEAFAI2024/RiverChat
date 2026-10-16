import { useLocalize } from '~/hooks';
import NaturalVoiceOption from './Option';
import { useNaturalVoice } from './Provider';

export default function VoiceSettings() {
  const localize = useLocalize();
  const voice = useNaturalVoice();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text-secondary">{localize('com_ui_voice_engine_separate')}</p>
      <NaturalVoiceOption className="flex items-center justify-between gap-4" />
      {!voice?.available && (
        <p className="text-sm text-text-secondary">{localize('com_ui_voice_engine_locked')}</p>
      )}
    </div>
  );
}
