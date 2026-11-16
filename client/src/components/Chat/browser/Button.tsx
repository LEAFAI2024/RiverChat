import { Button } from '@librechat/client';
import { useAtom, useAtomValue } from 'jotai';
import { activeGenerationCreatedAtByConvoId } from '@librechat/chat/react';
import { browserViewerConversationAtom } from './state';
import { useLocalize } from '~/hooks';

export function BrowserViewerButton({ conversationId }: { conversationId: string }) {
  const createdAt = useAtomValue(activeGenerationCreatedAtByConvoId(conversationId));
  const [openConversation, setOpenConversation] = useAtom(browserViewerConversationAtom);
  const localize = useLocalize();
  if (createdAt == null) return null;
  const isOpen = openConversation === conversationId;
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={isOpen}
      onClick={() => setOpenConversation(isOpen ? null : conversationId)}
    >
      {localize(isOpen ? 'com_ui_browser_viewer_hide' : 'com_ui_browser_viewer_open')}
    </Button>
  );
}
