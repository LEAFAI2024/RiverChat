import { useEffect, useMemo, useState } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { PermissionBits } from 'librechat-data-provider';
import type { TFileUpload } from 'librechat-data-provider';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@librechat/client';
import {
  getPrivateEmailSourceDetail,
  getPrivateEmailSourceAttachment,
  issuePrivateEmailSearchReference,
  privateEmailSourcePreviewUrl,
} from 'librechat-data-provider';
import { useUploadFileMutation } from '~/data-provider/Files/mutations';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import { whatsappAgentShareAtom } from '~/data-provider/Leaf/whatsappAgentShare';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

export type EmailShareSelection = {
  folder: string;
  uidValidity: string;
  uids: string[];
};

type SharedEmail = Awaited<ReturnType<typeof getPrivateEmailSourceDetail>>['data'];
type SharedEmailSource = { uid: string; handle: string; data: SharedEmail };

export default function ShareWithAgentDialog({
  accountId,
  mailboxId,
  mailboxRevision,
  source,
  close,
}: {
  accountId: string;
  mailboxId: string;
  mailboxRevision: number;
  source: EmailShareSelection;
  close: () => void;
}) {
  const localize = useLocalize();
  const context = useLeafContext(accountId);
  const agents = useListAgentsQuery({
    requiredPermission: PermissionBits.VIEW,
  });
  const upload = useUploadFileMutation();
  const openSpecialAgent = useSpecialAgent();
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const setShareQueue = useSetAtom(whatsappAgentShareAtom);
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedAttachments, setSelectedAttachments] = useState<string[]>([]);
  const [emailContents, setEmailContents] = useState<SharedEmailSource[]>([]);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const masterAgentId = context.data?.masterAgentId;
  const specialAgents = useMemo(
    () => agents.data?.data.filter((agent) => agent.id !== masterAgentId) ?? [],
    [agents.data?.data, masterAgentId],
  );
  const agentChoices = [
    ...(masterAgentId ? [{ id: masterAgentId, name: 'Master Agent' }] : []),
    ...specialAgents.map((agent) => ({
      id: agent.id,
      name: agent.name?.trim() || agent.id,
    })),
  ];

  useEffect(() => {
    let active = true;
    const session = captureLeafSession(accountId);
    setSourceLoading(true);
    setEmailContents([]);
    setSelectedAttachments([]);
    setError(undefined);
    void Promise.all(
      source.uids.map(async (uid) => {
        if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
        const reference = await issuePrivateEmailSearchReference(mailboxId, {
          folder: source.folder,
          uid,
          uidValidity: source.uidValidity,
          mailboxRevision,
        });
        if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
        const result = await getPrivateEmailSourceDetail({ handle: reference.handle }, mailboxId);
        if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
        if (
          result.source.sourceId !== reference.sourceId ||
          result.source.sourceRevision !== reference.sourceRevision ||
          result.data.message.uid !== uid ||
          result.data.bodyUnavailable
        ) {
          throw new Error('EMAIL_SOURCE_CHANGED');
        }
        return { uid, handle: reference.handle, data: result.data };
      }),
    )
      .then((contents) => {
        if (active && isLeafSessionCurrent(session)) setEmailContents(contents);
      })
      .catch(() => {
        if (active) setError(localize('com_ui_email_share_failed'));
      })
      .finally(() => {
        if (active) setSourceLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accountId, mailboxId, mailboxRevision, source, localize]);

  const submit = async () => {
    if (sending || !selectedAgent || sourceLoading || emailContents.length !== source.uids.length)
      return;
    const session = captureLeafSession(accountId);
    const assertCurrent = () => {
      if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
    };
    setSending(true);
    setError(undefined);
    try {
      const choice = agentChoices.find((agent) => agent.id === selectedAgent);
      if (!choice) throw new Error('EMAIL_SHARE_AGENT_UNAVAILABLE');
      if (choice.id !== masterAgentId && !getLeafRequestRoom(queryClient, user)) {
        throw new Error('ROOM_SELECTION_REQUIRED');
      }

      const contents = await Promise.all(
        emailContents.map(async ({ uid, handle }) => {
          assertCurrent();
          const result = await getPrivateEmailSourceDetail({ handle }, mailboxId);
          assertCurrent();
          if (result.data.message.uid !== uid || result.data.bodyUnavailable) {
            throw new Error('EMAIL_SOURCE_CHANGED');
          }
          return { uid, handle, data: result.data };
        }),
      );
      const fileText = contents
        .map(({ uid, data: email }) => {
          const sourceUrl = privateEmailSourcePreviewUrl({
            mailboxId,
            mailboxRevision,
            folder: source.folder,
            uid,
            uidValidity: source.uidValidity,
          });
          return [
            `Original email: ${new URL(sourceUrl, window.location.origin).href}`,
            [
              `Subject: ${email.message.subject || '(no subject)'}`,
              `From: ${email.message.from}`,
              `To: ${email.message.to}`,
              `Date: ${email.message.date}`,
              `Body truncated: ${email.bodyTruncated ? 'yes' : 'no'}`,
              '',
              email.body,
            ].join('\n'),
          ].join('\n');
        })
        .join('\n\n--- Shared email ---\n\n');
      if (new TextEncoder().encode(fileText).byteLength > 120_000) {
        throw new Error('EMAIL_SHARE_TOO_LARGE');
      }
      const emailSummaries = contents.map(({ uid, data: email }, index) => {
        const subject = email.message.subject?.trim() || '(no subject)';
        const summary = email.body.replace(/\s+/g, ' ').trim().slice(0, 180);
        const sourceUrl = privateEmailSourcePreviewUrl({
          mailboxId,
          mailboxRevision,
          folder: source.folder,
          uid,
          uidValidity: source.uidValidity,
        });
        return [
          `${index + 1}. ${subject}`,
          `From: ${email.message.from}`,
          `Summary: ${summary}${summary.length === 180 ? '…' : ''}`,
          `Original email: ${new URL(sourceUrl, window.location.origin).href}`,
        ].join('\n');
      });
      const hasTruncatedBody = contents.some(({ data: email }) => email.bodyTruncated);
      const selectedAttachmentEntries = contents.flatMap((email) =>
        email.data.attachments
          .filter(
            (attachment) =>
              attachment.partId &&
              selectedAttachments.includes(`${email.uid}:${attachment.partId}`),
          )
          .map((attachment) => ({ ...email, attachment })),
      );
      let selectedAttachmentBytes = 0;
      const downloadedAttachments = await Promise.all(
        selectedAttachmentEntries.map(async (entry) => {
          assertCurrent();
          const response = await getPrivateEmailSourceAttachment(
            { handle: entry.handle, partId: entry.attachment.partId! },
            mailboxId,
          );
          assertCurrent();
          if (entry.attachment.size !== null && response.size !== entry.attachment.size) {
            throw new Error('EMAIL_SOURCE_CHANGED');
          }
          selectedAttachmentBytes += response.size;
          if (selectedAttachmentBytes > 1_048_576) throw new Error('EMAIL_SHARE_TOO_LARGE');
          const binary = atob(response.contentBase64);
          const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
          if (bytes.byteLength !== response.size) throw new Error('EMAIL_ATTACHMENT_INVALID');
          const safeName = response.filename
            .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
            .slice(0, 180);
          return new File([bytes], safeName || 'email-attachment', {
            type: response.mimeType,
          });
        }),
      );
      const includedAttachmentsText = downloadedAttachments.length
        ? ` ${downloadedAttachments.length} selected original attachment(s) are included.`
        : '';
      const prompt = [
        `Please review the shared email${contents.length > 1 ? 's' : ''}. The available content is in the attached text file.${hasTruncatedBody ? ' At least one email body was truncated by the mail reader.' : ''}${includedAttachmentsText}`,
        emailSummaries.join('\n\n'),
      ].join('\n\n');
      const file = new File([fileText], `shared-email-${crypto.randomUUID()}.txt`, {
        type: 'text/plain',
      });
      const files = [file, ...downloadedAttachments];
      const uploadedFiles: TFileUpload[] = [];
      for (const selectedFile of files) {
        assertCurrent();
        const body = new FormData();
        body.append('endpoint', 'agents');
        body.append('file', selectedFile, encodeURIComponent(selectedFile.name));
        body.append('file_id', crypto.randomUUID());
        body.append('message_file', 'true');
        const uploaded = (await upload.mutateAsync(body)) as TFileUpload;
        assertCurrent();
        if (!uploaded) throw new Error('EMAIL_SHARE_UPLOAD_UNCONFIRMED');
        uploadedFiles.push(uploaded);
      }

      const shareId = crypto.randomUUID();
      setShareQueue({
        id: shareId,
        origin: 'email',
        ...(masterAgentId ? { masterAgentId } : {}),
        accountId,
        chatId: 'email-share',
        returnTo: '/email',
        targets: [
          {
            agentId: choice.id,
            name: choice.name,
            file: uploadedFiles[0],
            additionalFiles: uploadedFiles.slice(1),
            prompt,
          },
        ],
        index: 0,
        phase: 'opening',
      });
      if (choice.id === masterAgentId) {
        window.dispatchEvent(new Event('leaf:open-master'));
      } else if (!(await openSpecialAgent(choice.id))) {
        throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      }
      close();
    } catch (caught) {
      setShareQueue(null);
      const errorCode = caught instanceof Error ? caught.message : '';
      const messageKey =
        errorCode === 'EMAIL_SHARE_TOO_LARGE'
          ? 'com_ui_email_share_too_large'
          : errorCode === 'ROOM_SELECTION_REQUIRED'
            ? 'com_ui_email_share_room_required'
            : 'com_ui_email_share_failed';
      setError(localize(messageKey));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && close()}>
      <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{localize('com_ui_email_share_title')}</DialogTitle>
          <DialogDescription>{localize('com_ui_email_share_description')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4">
          <p className="text-text-secondary text-sm">
            {localize('com_ui_email_share_selected_count', {
              count: source.uids.length,
            })}
          </p>
          {(context.isLoading || agents.isLoading) && (
            <p role="status">{localize('com_ui_email_share_loading_agents')}</p>
          )}
          {(context.isError || agents.isError) && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_email_share_agents_failed')}
            </p>
          )}
          {sourceLoading && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_email_share_loading_content')}
            </p>
          )}
          {!sourceLoading &&
            emailContents.map(({ uid, data }) => (
              <section key={uid} className="space-y-2 rounded-md border p-3">
                <p className="font-medium break-words">
                  {data.message.subject || localize('com_ui_email_no_subject')}
                </p>
                {data.attachments.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-text-secondary text-sm">
                      {localize('com_ui_email_share_attachments')}
                    </p>
                    {data.attachments.map((attachment, attachmentIndex) => {
                      const key = `${uid}:${attachment.partId ?? attachmentIndex}`;
                      const checked = selectedAttachments.includes(key);
                      const tooLarge = attachment.size !== null && attachment.size > 512_000;
                      const available = !!attachment.partId && !tooLarge;
                      return (
                        <label
                          key={key}
                          className={`flex items-center gap-2 text-sm ${available ? 'cursor-pointer' : 'text-text-secondary'}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!available || sending}
                            onChange={() =>
                              setSelectedAttachments((current) =>
                                checked
                                  ? current.filter((item) => item !== key)
                                  : [...current, key],
                              )
                            }
                          />
                          <span className="min-w-0 flex-1 break-words">{attachment.filename}</span>
                          {attachment.size !== null && (
                            <span className="shrink-0">{Math.ceil(attachment.size / 1024)} KB</span>
                          )}
                          {tooLarge && (
                            <span>{localize('com_ui_email_share_attachment_limit')}</span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
                {data.attachmentsTruncated && (
                  <p role="status" className="text-text-secondary text-xs">
                    {localize('com_ui_email_share_attachments_truncated')}
                  </p>
                )}
              </section>
            ))}
          {agentChoices.map((agent) => (
            <label
              key={agent.id}
              className="flex cursor-pointer items-center gap-3 rounded-md border p-3"
            >
              <input
                type="radio"
                name="email-share-agent"
                value={agent.id}
                checked={selectedAgent === agent.id}
                onChange={() => setSelectedAgent(agent.id)}
              />
              <span className="min-w-0 break-words">{agent.name}</span>
            </label>
          ))}
          {error && (
            <p role="alert" className="text-status-error-strong text-sm">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={sending} onClick={close}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              disabled={
                sending ||
                !selectedAgent ||
                sourceLoading ||
                emailContents.length !== source.uids.length ||
                context.isLoading ||
                agents.isLoading ||
                context.isError ||
                agents.isError
              }
              onClick={() => void submit()}
            >
              {localize(sending ? 'com_ui_email_share_sending' : 'com_ui_email_share_submit')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
