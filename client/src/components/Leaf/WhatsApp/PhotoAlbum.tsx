import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from '@librechat/client';
import type { WhatsAppMessage } from 'librechat-data-provider';
import { useWhatsAppOwnerScope } from '~/data-provider/Leaf/whatsappConnection';
import useLocalize from '~/hooks/useLocalize';
import Media from './Media';
import Text from './Text';

interface PhotoAlbumProps {
  messages: WhatsAppMessage[];
  userId: string;
  accountId: string;
}

export default function PhotoAlbum({ messages, userId, accountId }: PhotoAlbumProps) {
  const localize = useLocalize();
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const [selection, setSelection] = useState<{
    userId: string;
    accountId: string;
    generation: number;
    chatId: string;
    messageId: string;
  }>();
  const selectedIndex =
    scope.active &&
    selection?.userId === userId &&
    selection.accountId === accountId &&
    selection.generation === scope.session.generation
      ? messages.findIndex(
          (message) => message.id === selection.messageId && message.chatId === selection.chatId,
        )
      : -1;
  const selected = selectedIndex >= 0 ? messages[selectedIndex] : undefined;
  const open = (message: WhatsAppMessage) =>
    setSelection({
      userId,
      accountId,
      generation: scope.session.generation,
      chatId: message.chatId,
      messageId: message.id,
    });

  return (
    <Dialog
      open={selected !== undefined}
      onOpenChange={(isOpen) => !isOpen && setSelection(undefined)}
    >
      <div
        role="group"
        aria-label={localize('com_ui_whatsapp_album', { count: messages.length })}
        className="grid w-72 max-w-full grid-cols-2 gap-1"
      >
        {messages.slice(0, 4).map((message, index) => (
          <div
            key={message.id}
            data-message-id={message.id}
            className="rounded-theme-control relative aspect-square min-w-0 overflow-hidden"
          >
            <Media
              userId={userId}
              accountId={accountId}
              chatId={message.chatId}
              messageId={message.id}
              mediaType="image"
              filename={message.media?.filename}
              compact
              onOpen={() => open(message)}
            />
            {index === 3 && messages.length > 4 && (
              <Button
                variant="floating"
                size="bare"
                className="absolute inset-0 h-full w-full"
                aria-label={localize('com_ui_whatsapp_album_open', { count: messages.length })}
                onClick={() => open(message)}
              >
                +{messages.length - 4}
              </Button>
            )}
          </div>
        ))}
      </div>
      {messages.slice(1).some((message) => message.text || message.media?.caption) && (
        <details className="text-xs">
          <summary className="cursor-pointer">{localize('com_ui_whatsapp_photo_captions')}</summary>
          <ul className="space-y-2 pt-2">
            {messages.slice(1).map((message) => (
              <li key={message.id}>
                {message.text !== undefined && <Text text={message.text} />}
                {message.media?.caption !== undefined && message.media.caption !== message.text && (
                  <Text text={message.media.caption} />
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {selected && (
        <DialogContent
          data-message-id={selected.id}
          aria-describedby={undefined}
          className="max-h-[90vh] max-w-3xl overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>
              {localize('com_ui_whatsapp_album', { count: messages.length })}
            </DialogTitle>
          </DialogHeader>
          <div className="min-w-0 space-y-3 px-6">
            <Media
              key={JSON.stringify([userId, accountId, selected.chatId, selected.id])}
              userId={userId}
              accountId={accountId}
              chatId={selected.chatId}
              messageId={selected.id}
              mediaType="image"
              filename={selected.media?.filename}
              expanded
            />
            {selected.text !== undefined && <Text text={selected.text} />}
            {selected.media?.caption !== undefined && selected.media.caption !== selected.text && (
              <Text text={selected.media.caption} />
            )}
            <time
              dateTime={selected.timestamp}
              title={selected.timestamp}
              className="text-text-secondary block text-xs"
            >
              {new Date(selected.timestamp).toLocaleString()}
            </time>
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={selectedIndex === 0}
                onClick={() => open(messages[selectedIndex - 1])}
              >
                {localize('com_ui_whatsapp_media_previous')}
              </Button>
              <span aria-live="polite" className="text-text-secondary text-sm">
                {selectedIndex + 1} / {messages.length}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={selectedIndex === messages.length - 1}
                onClick={() => open(messages[selectedIndex + 1])}
              >
                {localize('com_ui_whatsapp_media_next')}
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
