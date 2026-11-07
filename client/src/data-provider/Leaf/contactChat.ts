import { useLayoutEffect, useMemo, useRef } from 'react';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WhatsAppChat } from 'librechat-data-provider';
import { isLeafSessionCurrent } from './session';
import { useWhatsAppSession } from './whatsapp';

/** URL parameters select a contact, never establish account ownership. */
export function parseContactChatLink(search: string) {
  const parameters = new URLSearchParams(search);
  const accountId = parameters.get('accountId');
  const chatId = parameters.get('chatId');
  if (!parameters.has('accountId') && !parameters.has('chatId')) return undefined;
  if (
    parameters.getAll('accountId').length !== 1 ||
    parameters.getAll('chatId').length !== 1 ||
    !accountId?.trim() ||
    accountId !== accountId.trim() ||
    accountId.includes('\0') ||
    accountId.length > 256 ||
    !chatId?.trim() ||
    chatId !== chatId.trim() ||
    chatId.includes('\0') ||
    chatId.length > 256
  )
    return null;
  return {
    accountId,
    chatId,
    ...(parameters.get('source') === 'chat' ? { capturedChat: true } : {}),
  };
}

export function whatsappChatSourcePath(accountId: string, chatId: string): string {
  return `/whatsapp?${new URLSearchParams({ accountId, chatId, source: 'chat' }).toString()}`;
}

export function useContactChat(
  userId: string,
  accountId: string,
  contactId?: string,
  kind: 'personal' | 'company' = 'personal',
  capturedChat = false,
) {
  const client = useQueryClient();
  const { session, active } = useWhatsAppSession(userId);
  const target = `${capturedChat}\u0000${kind}\u0000${accountId}\u0000${contactId ?? ''}`;
  const currentTarget = useRef(target);
  currentTarget.current = target;
  const validTarget =
    !!accountId.trim() &&
    accountId === accountId.trim() &&
    !accountId.includes('\0') &&
    accountId.length <= 256 &&
    !!contactId?.trim() &&
    contactId === contactId.trim() &&
    !contactId.includes('\0') &&
    contactId.length <= 256;
  const key = useMemo(
    () => [
      'leaf-contact-chat',
      userId,
      session.generation,
      kind,
      accountId,
      contactId,
      capturedChat,
    ],
    [userId, session.generation, kind, accountId, contactId, capturedChat],
  );
  const lifetime = useMemo(() => ({ key, retired: false }), [key]);
  useLayoutEffect(() => {
    lifetime.retired = false;
    return () => {
      lifetime.retired = true;
      client.removeQueries(key, { exact: true });
    };
  }, [client, key, lifetime]);
  const query = useQuery<WhatsAppChat, Error>(
    key,
    async ({ signal }) => {
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (lifetime.retired || !validTarget || currentTarget.current !== target)
        throw new Error('WHATSAPP_CONTACT_CHAT_TARGET_INVALID');
      const path =
        kind === 'company' || capturedChat
          ? `chats/${encodeURIComponent(contactId ?? '')}`
          : `contacts/${encodeURIComponent(contactId ?? '')}/chat`;
      const chat = await request.get<WhatsAppChat>(
        `${apiBaseUrl()}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/${path}`,
        { signal },
      );
      if (signal?.aborted) throw new Error('WHATSAPP_CONTACT_CHAT_READ_RETIRED');
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (lifetime.retired || currentTarget.current !== target)
        throw new Error('WHATSAPP_CONTACT_CHAT_TARGET_INVALID');
      if (
        !chat ||
        chat.id !== contactId ||
        (chat.title !== undefined && typeof chat.title !== 'string') ||
        typeof chat.lastMessageAt !== 'string' ||
        !Number.isFinite(Date.parse(chat.lastMessageAt)) ||
        !(chat.mode === null || ['off', 'draft', 'auto'].includes(chat.mode))
      )
        throw new Error('WHATSAPP_CONTACT_CHAT_INVALID');
      return chat;
    },
    { enabled: active && validTarget, retry: false, cacheTime: 0, refetchOnWindowFocus: false },
  );
  const refetch: typeof query.refetch = async (...args) => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (lifetime.retired || !validTarget || currentTarget.current !== target)
      throw new Error('WHATSAPP_CONTACT_CHAT_TARGET_INVALID');
    return query.refetch(...args);
  };
  return { ...query, refetch, data: active && validTarget ? query.data : undefined, active };
}
