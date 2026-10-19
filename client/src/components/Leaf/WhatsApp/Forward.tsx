import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@librechat/client';
import type {
  WhatsAppChat,
  WhatsAppMessage,
} from '../../../../../packages/data-provider/src/whatsapp';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
  useWhatsAppOwnerScope,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppForwardPreview, useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { useWhatsAppChats } from '~/data-provider/Leaf/whatsapp';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

type ForwardProps = {
  userId: string;
  accountId: string;
  source: WhatsAppMessage;
  close: () => void;
};

export default function Forward(props: ForwardProps) {
  const scope = useWhatsAppOwnerScope(props.userId, props.accountId);
  if (!scope.active) return null;
  return (
    <ScopedForward
      key={JSON.stringify([
        props.userId,
        scope.session.generation,
        props.accountId,
        props.source.chatId,
        props.source.id,
      ])}
      {...props}
    />
  );
}

function ScopedForward({ userId, accountId, source, close }: ForwardProps) {
  const localize = useLocalize();
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<WhatsAppChat>();
  const [rejectedFingerprint, setRejectedFingerprint] = useState<string>();
  const [retiredRejection, setRetiredRejection] = useState<string>();
  const preview = useWhatsAppForwardPreview(userId, accountId, source.chatId, source.id);
  const message = preview.data?.message;
  const chats = useWhatsAppChats(userId, accountId, false, search);
  const recipients = chats.data?.pages.flatMap((page) => page.items);
  const features = useWhatsAppFeatures(userId);
  const connection = useWhatsAppConnection(userId, accountId, features.data?.connections === true);
  const send = useWhatsAppSend(userId, accountId, target?.id ?? '');
  const matching = send.acknowledgedInput?.forward;
  const accepted =
    send.data?.status === 'sent' &&
    matching?.chatId === source.chatId &&
    matching.messageId === source.id &&
    matching.previewFingerprint === preview.data?.previewFingerprint;
  const frozen = send.isLoading || send.unresolved || accepted;
  const rejection =
    send.errorCode === 'WHATSAPP_FORWARD_SOURCE_CHANGED' &&
    send.variables?.kind === 'send' &&
    send.variables.input.clientRequestId !== retiredRejection
      ? send.variables.input.forward?.previewFingerprint
      : undefined;
  const { block: blockPreview } = preview;
  useEffect(() => {
    if (!rejection) return;
    blockPreview(rejection);
    setRejectedFingerprint(rejection);
  }, [rejection, blockPreview]);
  const versionRejected =
    !!preview.data &&
    (rejection === preview.data.previewFingerprint ||
      rejectedFingerprint === preview.data.previewFingerprint);
  const connected =
    features.data?.manualSend === true &&
    connection.data?.verifiedConnected === true &&
    !features.isError &&
    !connection.isError;
  if (!send.active) return null;
  const cancel = () => {
    preview.retire();
    send.retire();
    close();
  };
  const retryPreview = () => {
    if (frozen) return;
    setRetiredRejection(send.variables?.input.clientRequestId);
    setRejectedFingerprint(undefined);
    setTarget(undefined);
    preview.retry();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-full max-w-lg overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{localize('com_ui_whatsapp_forward')}</DialogTitle>
            <Button variant="ghost" size="sm" onClick={cancel}>
              {localize('com_ui_close')}
            </Button>
          </div>
          <DialogDescription>{localize('com_ui_whatsapp_forward_scope')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4 text-sm">
          <Status loading={preview.isLoading} error={preview.error} retry={retryPreview} />
          {!frozen && versionRejected && (
            <Button variant="outline" size="sm" onClick={retryPreview}>
              {localize('com_ui_whatsapp_retry')}
            </Button>
          )}
          {message && (
            <div className="border-border-medium min-w-0 space-y-1 border-l-2 pl-2">
              <p className="text-text-secondary break-all text-xs">
                {message.senderName ?? message.senderId ?? message.chatId} ·{' '}
                <time dateTime={message.timestamp}>
                  {new Date(message.timestamp).toLocaleString()}
                </time>
              </p>
              <p className="line-clamp-3 whitespace-pre-wrap break-words">
                {message.text ?? message.media?.caption}
              </p>
              {message.media && (
                <p className="break-all text-xs">
                  {message.media.filename ??
                    localize('com_ui_whatsapp_attachment', { type: message.media.type })}
                </p>
              )}
            </div>
          )}
          {!target ? (
            <>
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label={localize('com_ui_whatsapp_forward_recipient')}
                placeholder={localize('com_ui_whatsapp_search_placeholder')}
              />
              <Status
                loading={chats.isLoading}
                error={chats.error}
                retry={() => void chats.refetch()}
              />
              {recipients?.length === 0 &&
                !chats.isLoading &&
                !chats.isFetching &&
                !chats.hasNextPage &&
                !chats.error && (
                  <p role="status" className="text-text-secondary py-3 text-sm">
                    {localize(
                      search.trim()
                        ? 'com_ui_whatsapp_no_filtered_chats'
                        : 'com_ui_whatsapp_no_chats',
                    )}
                  </p>
                )}
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {recipients?.map((chat) => (
                  <li key={chat.id}>
                    <Button
                      variant="row-action"
                      size="row"
                      className="w-full justify-start whitespace-normal text-left"
                      onClick={() => setTarget(chat)}
                    >
                      <span className="truncate">{chat.title ?? chat.id}</span>
                    </Button>
                  </li>
                ))}
              </ul>
              {chats.hasNextPage && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={chats.isFetching}
                  onClick={() => void chats.fetchNextPage()}
                >
                  {localize('com_ui_whatsapp_more_chats')}
                </Button>
              )}
            </>
          ) : (
            <>
              <p className="break-words">
                {localize('com_ui_whatsapp_forward_to', { name: target.title ?? target.id })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={frozen}
                  onClick={() => setTarget(undefined)}
                >
                  {localize('com_ui_whatsapp_forward_change')}
                </Button>
                <Button
                  size="sm"
                  disabled={
                    frozen || !connected || !preview.data || preview.isLoading || versionRejected
                  }
                  onClick={() =>
                    send.send('', {
                      forward: preview.source(),
                    })
                  }
                >
                  {localize('com_ui_whatsapp_forward_confirm')}
                </Button>
              </div>
              {send.isLoading && <p role="status">{localize('com_ui_whatsapp_send_pending')}</p>}
              {!connected && (
                <p role="status">{localize('com_ui_whatsapp_send_connection_required')}</p>
              )}
              {accepted && <p role="status">{localize('com_ui_whatsapp_send_ack')}</p>}
              {send.unresolved && (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="alert">{localize('com_ui_whatsapp_send_uncertain_compact')}</p>
                  <Button variant="link" size="sm" disabled={send.isLoading} onClick={send.recover}>
                    {localize('com_ui_whatsapp_send_check')}
                  </Button>
                </div>
              )}
              {send.data?.status === 'rejected' && (
                <p role="alert">{localize('com_ui_whatsapp_send_rejected')}</p>
              )}
              {send.error && !send.unresolved && (
                <p role="alert">{localize('com_ui_whatsapp_send_error')}</p>
              )}
              {send.errorCode && (
                <details className="text-xs">
                  <summary>{localize('com_ui_whatsapp_error_details')}</summary>
                  <p className="break-all">{send.errorCode}</p>
                </details>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
