import { atom } from 'jotai';
import { apiBaseUrl } from 'librechat-data-provider';
import type { TFileUpload } from 'librechat-data-provider';

export function createWhatsAppOriginalMediaUrl(
  accountId: string,
  chatId: string,
  messageId: string,
) {
  return `${apiBaseUrl()}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/media`;
}

export function createWhatsAppAgentSharePrompt(
  message: string | undefined,
  prompt: string | undefined,
  returnTo: string,
  sourceMediaUrl?: string,
) {
  return [
    message ??
      prompt ??
      'The user shared a WhatsApp attachment with you. A copy of the original file is attached to this message. Use that attached file if the user asks you to send or email it.',
    `Original conversation: [Open the original WhatsApp conversation](<${returnTo}>)`,
    ...(sourceMediaUrl
      ? [`Original attachment: [Open the original WhatsApp attachment](<${sourceMediaUrl}>)`]
      : []),
  ].join('\n\n');
}

export function createAgentSharePrompt(
  message: string | undefined,
  prompt: string | undefined,
  chatId: string,
  returnTo: string,
  sourceMediaUrl?: string,
) {
  if (chatId === 'filex') {
    return (
      message ??
      prompt ??
      'The user shared a FileX file with you. Use the authorized FileX tools for this project to read it.'
    );
  }

  return createWhatsAppAgentSharePrompt(message, prompt, returnTo, sourceMediaUrl);
}

type AgentShareTargetBase = {
  agentId: string;
  name: string;
};

export type WhatsAppAgentShareTarget = AgentShareTargetBase &
  (
    | {
        file: TFileUpload;
        additionalFiles?: TFileUpload[];
        prompt?: string;
        message?: never;
      }
    | { file?: never; additionalFiles?: never; prompt?: never; message: string }
  );

export type WhatsAppAgentShareQueue = {
  id: string;
  masterAgentId?: string;
  accountId: string;
  chatId: string;
  returnTo: string;
  sourceMediaUrl?: string;
  origin?: 'whatsapp' | 'email';
  targets: WhatsAppAgentShareTarget[];
  index: number;
  phase: 'ready' | 'starting' | 'accepted' | 'running' | 'opening' | 'error';
};

export function acknowledgeFilexAgentShare(
  queue: WhatsAppAgentShareQueue | null,
  agentId: string | undefined,
): WhatsAppAgentShareQueue | null {
  if (
    queue?.chatId !== 'filex' ||
    queue.phase !== 'starting' ||
    queue.targets[queue.index]?.agentId !== agentId
  ) {
    return queue;
  }
  return { ...queue, phase: 'accepted' };
}

/** In-memory handoff from WhatsApp to the standard Agent composer. */
export const whatsappAgentShareAtom = atom<WhatsAppAgentShareQueue | null>(null);
export const whatsappAgentShareCompletionAtom = atom<{
  accountId: string;
  chatId: string;
  returnTo: string;
  delivered: Pick<WhatsAppAgentShareTarget, 'agentId' | 'name'>[];
  pending: Pick<WhatsAppAgentShareTarget, 'agentId' | 'name'>[];
  masterAgentId?: string;
  openFailed?: boolean;
  sendFailed?: boolean;
  opening?: boolean;
} | null>(null);

const claimedActions = new Set<string>();

export function claimWhatsAppAgentShareAction(
  shareId: string,
  index: number,
  action: 'submit' | 'open' | 'complete',
): boolean {
  const key = `${shareId}:${index}:${action}`;
  if (claimedActions.has(key)) return false;
  claimedActions.add(key);
  return true;
}

export function clearWhatsAppAgentShareActions(shareId: string): void {
  const prefix = `${shareId}:`;
  for (const action of claimedActions) {
    if (action.startsWith(prefix)) claimedActions.delete(action);
  }
}
