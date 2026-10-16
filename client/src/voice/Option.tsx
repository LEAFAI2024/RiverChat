import { forwardRef } from 'react';
import { AudioLines } from 'lucide-react';
import { Switch } from '@librechat/client';
import type { HTMLAttributes } from 'react';
import { useLocalize } from '~/hooks';
import { useNaturalVoice } from './Provider';

const NaturalVoiceOption = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function NaturalVoiceOption(props, ref) {
    const localize = useLocalize();
    const voice = useNaturalVoice();
    const description = voice?.available
      ? undefined
      : localize(voice?.unavailableReason ?? 'com_ui_natural_voice_unavailable');

    return (
      <div {...props} ref={ref}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AudioLines className="icon-md" aria-hidden="true" />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="line-clamp-2 min-h-10 max-w-36 leading-5">
              {localize('com_ui_natural_voice_conversation')}
            </span>
            {description && (
              <span
                className="block max-w-48 truncate text-xs text-text-secondary"
                title={description}
              >
                {description}
              </span>
            )}
          </div>
        </div>
        <Switch
          checked={voice?.enabled ?? false}
          disabled={!voice?.available || voice.busy}
          onCheckedChange={() => voice?.toggle()}
          aria-label={localize('com_ui_natural_voice_conversation')}
          title={description}
          className="shrink-0"
        />
      </div>
    );
  },
);

export default NaturalVoiceOption;
