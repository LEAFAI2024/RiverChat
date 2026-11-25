import { atom } from 'jotai';
import type { TFileUpload } from 'librechat-data-provider';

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
