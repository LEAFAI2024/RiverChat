import { memo } from 'react';
import { useWatch } from 'react-hook-form';
import { useIsSubmitting } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import PrimaryAssistant from '~/components/UnifiedSidebar/PrimaryAssistant';
import { useChatFormContext } from '~/Providers';
import { getAssistantStatus } from './presence';
import { useLocalize } from '~/hooks';

type MobileAssistantProps = {
  index: number;
  latestMessage?: TMessage | null;
  isComposerFocused: boolean;
};

const keepSidebarState = () => {};
const statusKeys = {
  idle: 'com_ui_leaf_assistant_status_idle',
  ready: 'com_ui_leaf_assistant_status_ready',
  working: 'com_ui_leaf_assistant_status_working',
  tools: 'com_ui_leaf_assistant_status_tools',
} as const;

function MobileAssistant({ index, latestMessage, isComposerFocused }: MobileAssistantProps) {
  const { control } = useChatFormContext();
  const draft = useWatch({ control, name: 'text' });
  const isSubmitting = useIsSubmitting(index);
  const localize = useLocalize();
  const status = getAssistantStatus({ draft, isComposerFocused, isSubmitting, latestMessage });

  return (
    <PrimaryAssistant
      compact
      mood={status === 'ready' ? 'happy' : 'neutral'}
      statusLabel={localize(statusKeys[status])}
      onNavigate={keepSidebarState}
    />
  );
}

export default memo(MobileAssistant);
