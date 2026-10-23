import { memo } from 'react';
import { useAtomValue } from 'jotai';
import { useWatch } from 'react-hook-form';
import { useIsSubmitting } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import { assistantNameAtom } from '~/components/UnifiedSidebar/assistantState';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { useChatFormContext } from '~/Providers';
import { getAssistantStatus } from './presence';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import './Floating.css';

type FloatingAssistantProps = {
  index: number;
  latestMessage?: TMessage | null;
  isComposerFocused: boolean;
};

const statusKeys = {
  idle: 'com_ui_leaf_assistant_status_idle',
  ready: 'com_ui_leaf_assistant_status_ready',
  working: 'com_ui_leaf_assistant_status_working',
  tools: 'com_ui_leaf_assistant_status_tools',
} as const;

function FloatingAssistant({ index, latestMessage, isComposerFocused }: FloatingAssistantProps) {
  const { control } = useChatFormContext();
  const draft = useWatch({ control, name: 'text' });
  const isSubmitting = useIsSubmitting(index);
  const localize = useLocalize();
  const savedName = useAtomValue(assistantNameAtom);
  const assistantName = savedName.trim() || localize('com_ui_leaf_assistant');
  const status = getAssistantStatus({ draft, isComposerFocused, isSubmitting, latestMessage });

  return (
    <div className="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center lg:hidden">
      <div
        className={cn(
          'leaf-floating-assistant text-text-primary bg-surface-primary/90 flex items-center gap-2 rounded-full border border-border-light px-2.5 py-1.5 shadow-lg backdrop-blur-md',
          status === 'idle' && 'leaf-floating-assistant--idle',
          (status === 'working' || status === 'tools') && 'leaf-floating-assistant--working',
        )}
        data-status={status}
        role="status"
      >
        <AssistantFaceIcon
          className="leaf-floating-assistant__face shrink-0"
          mood={status === 'ready' ? 'happy' : 'neutral'}
          size={30}
        />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="text-sm font-semibold">{assistantName}</span>
          <span className="text-text-secondary text-xs">{localize(statusKeys[status])}</span>
        </span>
        {(status === 'working' || status === 'tools') && (
          <span className="leaf-floating-assistant__activity bg-text-secondary ml-0.5 size-1.5 shrink-0 rounded-full" />
        )}
      </div>
    </div>
  );
}

export default memo(FloatingAssistant);
