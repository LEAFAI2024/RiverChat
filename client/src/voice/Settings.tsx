import { useLocalize } from '~/hooks';

export default function VoiceSettings() {
  const localize = useLocalize();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-secondary text-sm">{localize('com_ui_voice_engine_separate')}</p>
      <p className="text-text-secondary text-sm">{localize('com_ui_voice_engine_locked')}</p>
    </div>
  );
}
