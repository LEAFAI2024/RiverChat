import { useMemo, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { EToolResources, PermissionBits } from 'librechat-data-provider';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  useToastContext,
} from '@librechat/client';
import type { TFileUpload } from 'librechat-data-provider';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import {
  clearWhatsAppAgentShareActions,
  whatsappAgentShareAtom,
} from '~/data-provider/Leaf/whatsappAgentShare';
import { useUploadFileMutation } from '~/data-provider/Files/mutations';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import useLocalize from '~/hooks/useLocalize';

export default function ShareWithAgentDialog({
  userId,
  accountId,
  chatId,
  message,
  close,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  message: WhatsAppMessage;
  close: () => void;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const media = useWhatsAppMedia(userId, accountId, chatId, message.id, {
    enabled: true,
    lazy: true,
    filename: message.media?.filename,
  });
  const context = useLeafContext(accountId);
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const upload = useUploadFileMutation();
  const openSpecialAgent = useSpecialAgent();
  const setShareQueue = useSetAtom(whatsappAgentShareAtom);
  const [selected, setSelected] = useState<string[]>([]);
  const [saveToLibrary, setSaveToLibrary] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string>();
  const masterAgentId = context.data?.masterAgentId;
  const specialAgents = useMemo(
    () => agents.data?.data.filter((agent) => agent.id !== masterAgentId) ?? [],
    [agents.data?.data, masterAgentId],
  );

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id],
    );

  const submit = async () => {
    if (sendingRef.current) return;
    const chosen = [
      ...(masterAgentId && selected.includes(masterAgentId)
        ? [{ id: masterAgentId, name: localize('com_ui_whatsapp_share_attachment_master') }]
        : []),
      ...specialAgents
        .filter((agent) => selected.includes(agent.id))
        .map((agent) => ({ id: agent.id, name: agent.name?.trim() || agent.id })),
    ];
    if (!chosen.length) {
      setError(localize('com_ui_whatsapp_share_attachment_select_agent'));
      return;
    }
    if (!media.active || !media.isCurrent()) {
      setError(localize('com_ui_whatsapp_share_attachment_session_changed'));
      return;
    }
    if (!message.media?.filename) {
      setError(localize('com_ui_whatsapp_share_attachment_filename_missing'));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(undefined);
    const librarySaved: string[] = [];
    const shareId = crypto.randomUUID();
    try {
      const blob = media.data instanceof Blob ? media.data : await media.download.retrieve();
      if (!media.isCurrent() || !media.active) throw new Error('WHATSAPP_MEDIA_SCOPE_CHANGED');
      const mimeType = blob.type.split(';')[0].trim();
      if (!mimeType) throw new Error('WHATSAPP_MEDIA_MIME_TYPE_MISSING');
      const file = new File([blob], message.media.filename, { type: mimeType });
      const targets: { agentId: string; name: string; file: TFileUpload }[] = [];
      let sharedUpload: Awaited<ReturnType<typeof upload.mutateAsync>> | undefined;

      for (const target of chosen) {
        let uploaded = sharedUpload;
        if (saveToLibrary || !uploaded) {
          const body = new FormData();
          body.append('endpoint', 'agents');
          body.append('file', file, encodeURIComponent(file.name));
          body.append('file_id', crypto.randomUUID());
          if (saveToLibrary) {
            body.append('agent_id', target.id);
            body.append('tool_resource', EToolResources.context);
          } else {
            body.append('message_file', 'true');
          }
          uploaded = await upload.mutateAsync(body);
          if (saveToLibrary) librarySaved.push(target.name);
          else sharedUpload = uploaded;
        }
        if (!uploaded) throw new Error('WHATSAPP_AGENT_FILE_UPLOAD_UNCONFIRMED');
        targets.push({ agentId: target.id, name: target.name, file: uploaded });
      }

      if (!media.isCurrent() || !media.active) throw new Error('WHATSAPP_MEDIA_SCOPE_CHANGED');
      setShareQueue({
        id: shareId,
        ...(masterAgentId ? { masterAgentId } : {}),
        accountId,
        chatId,
        returnTo: `/whatsapp?${new URLSearchParams({ accountId, chatId, source: 'chat' })}`,
        targets,
        index: 0,
        phase: 'opening',
      });
      const first = targets[0];
      if (first.agentId === masterAgentId) {
        window.dispatchEvent(new Event('leaf:open-master'));
      } else if (!(await openSpecialAgent(first.agentId))) {
        throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      }
      close();
      showToast({
        message: localize('com_ui_whatsapp_share_attachment_preparing'),
        status: 'info',
      });
    } catch (cause) {
      clearWhatsAppAgentShareActions(shareId);
      setShareQueue(null);
      const reason = cause instanceof Error ? cause.message : 'ATTACHMENT_SHARE_FAILED';
      setError(
        librarySaved.length > 0
          ? localize('com_ui_whatsapp_share_attachment_saved_but_not_sent', {
              names: librarySaved.join(', '),
              reason,
            })
          : localize('com_ui_whatsapp_share_attachment_no_chat_received', { reason }),
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) close();
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{localize('com_ui_whatsapp_share_attachment')}</DialogTitle>
          <DialogDescription>
            {localize('com_ui_whatsapp_share_attachment_description')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4">
          <p className="text-text-primary text-sm break-all">{message.media?.filename}</p>
          {(context.isLoading || agents.isLoading) && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_share_attachment_loading_agents')}
            </p>
          )}
          {(context.isError || agents.isError) && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_share_attachment_agents_error')}
            </p>
          )}
          {!context.isLoading && !context.isError && !masterAgentId && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_share_attachment_master_unavailable')}
            </p>
          )}
          {!agents.isLoading && !agents.isError && !masterAgentId && specialAgents.length === 0 && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_share_attachment_no_agents')}
            </p>
          )}
          {masterAgentId && (
            <label className="flex cursor-pointer items-center gap-3 rounded-md border p-3">
              <input
                type="checkbox"
                checked={selected.includes(masterAgentId)}
                onChange={() => toggle(masterAgentId)}
              />
              <span>{localize('com_ui_whatsapp_share_attachment_master')}</span>
            </label>
          )}
          {specialAgents.map((agent) => (
            <label
              key={agent.id}
              className="flex cursor-pointer items-center gap-3 rounded-md border p-3"
            >
              <input
                type="checkbox"
                checked={selected.includes(agent.id)}
                onChange={() => toggle(agent.id)}
              />
              <span className="min-w-0 break-words">{agent.name?.trim() || agent.id}</span>
            </label>
          ))}
          <label className="flex cursor-pointer items-center gap-3 rounded-md border p-3">
            <input
              type="checkbox"
              checked={saveToLibrary}
              onChange={(event) => setSaveToLibrary(event.target.checked)}
            />
            <span>{localize('com_ui_whatsapp_share_attachment_save_to_library')}</span>
          </label>
          {error && (
            <p role="alert" className="text-status-error-strong text-sm">
              {error}
            </p>
          )}
          {media.download.isLoading && (
            <p role="status">{localize('com_ui_whatsapp_share_attachment_reading')}</p>
          )}
          {media.download.error && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_share_attachment_read_error', {
                reason: media.download.error.message,
              })}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={sending} onClick={close}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              disabled={
                sending ||
                selected.length === 0 ||
                context.isLoading ||
                agents.isLoading ||
                context.isError ||
                agents.isError
              }
              onClick={() => void submit()}
            >
              {localize(
                sending
                  ? 'com_ui_whatsapp_share_attachment_submitting'
                  : 'com_ui_whatsapp_share_attachment_submit',
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
