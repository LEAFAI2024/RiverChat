import { Mic } from 'lucide-react';
import type { Dictation } from '~/hooks/Input/useDictation';
import useLocalize from '~/hooks/useLocalize';
import Waveform from './Waveform';

/** Capture feedback has its own row so it cannot cover the editable draft. */
export default function Capture({ dictation }: { dictation: Dictation }) {
  const localize = useLocalize();
  if (!dictation.active && !dictation.starting && !dictation.transcribing) return null;
  let status = localize('com_ui_listening');
  if (dictation.transcribing) status = localize('com_ui_transcribing');
  else if (dictation.starting) status = localize('com_ui_microphone_requesting');
  else if (dictation.restarting) status = localize('com_ui_microphone_reconnecting');

  return (
    <div className="text-text-secondary px-5 pb-2 text-sm">
      <div className="flex items-center gap-2" role="status" aria-live="polite">
        <Mic className="size-4 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </div>
      {dictation.active && !dictation.restarting && dictation.captureStream && (
        <Waveform
          active={dictation.active}
          stream={dictation.captureStream}
          className="pointer-events-none h-8"
        />
      )}
      {dictation.transcript && (
        <p className="mt-1 max-h-24 overflow-y-auto break-words whitespace-pre-wrap">
          {dictation.transcript}
        </p>
      )}
    </div>
  );
}
