import { useEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { request } from 'librechat-data-provider';
import type { WhatsAppGroupInfo } from '../../../../packages/data-provider/src/whatsappGroup';
import type { WhatsAppMessage } from '../../../../packages/data-provider/src/whatsapp';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';

const id = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const date = z.string().datetime({ offset: true });
const groupSchema: z.ZodType<WhatsAppGroupInfo> = z
  .object({
    id,
    name: id.optional(),
    ownerId: id.optional(),
    updatedAt: date,
    participantsUpdatedAt: date.optional(),
    participants: z.array(
      z
        .object({
          id,
          name: id.optional(),
          role: z.enum(['member', 'admin', 'superadmin']),
        })
        .strict(),
    ),
    source: z.literal('local_wacli_store'),
  })
  .strict()
  .refine(
    (group) =>
      new Set(group.participants.map((member) => member.id)).size === group.participants.length,
  );
export const whatsappMessageSchema: z.ZodType<WhatsAppMessage> = z
  .object({
    id,
    chatId: id,
    chatTitle: z.string().optional(),
    senderId: id.optional(),
    senderName: id.optional(),
    timestamp: date,
    fromMe: z.boolean(),
    text: z.string().optional(),
    replyText: z.string().nullable().optional(),
    replyTo: z.object({ messageId: id, senderId: id.optional() }).strict().optional(),
    forwarded: z.boolean().optional(),
    media: z
      .object({
        type: id,
        mimeType: z.string().optional(),
        filename: z.string().optional(),
        caption: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function useSnapshot<T>(
  userId: string,
  accountId: string,
  chatId: string,
  resource: string,
  enabled: boolean,
  schema: z.ZodType<T>,
  matches: (result: T) => boolean,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const generation = scope.session.generation;
  const queryKey = useMemo(
    () => ['leaf-whatsapp', userId, generation, accountId, chatId, resource],
    [userId, generation, accountId, chatId, resource],
  );
  const identity = JSON.stringify(queryKey);
  const readable = scope.active && enabled && !!accountId.trim() && !!chatId.trim();
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const query = useQuery<T, Error>(
    queryKey,
    async ({ signal }) => {
      const check = () => {
        scope.check();
        if (signal?.aborted || current.current.identity !== identity || !current.current.readable)
          throw new Error('WHATSAPP_READ_RETIRED');
      };
      check();
      const response = await request.get(
        `${whatsappAccountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/${resource}`,
        { signal },
      );
      check();
      const result = schema.parse(response);
      if (!matches(result)) throw new Error('WHATSAPP_SNAPSHOT_IDENTITY_INVALID');
      return result;
    },
    {
      enabled: readable,
      retry: false,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  );
  const { queryClient } = scope;
  useEffect(() => {
    if (!readable) void queryClient.cancelQueries(queryKey, { exact: true });
    return () => {
      void queryClient.cancelQueries(queryKey, { exact: true });
    };
  }, [queryClient, queryKey, readable]);
  return {
    ...query,
    active: scope.active,
    data: readable && !query.isError ? query.data : undefined,
  };
}

export function useWhatsAppGroupInfo(
  userId: string,
  accountId: string,
  chatId: string,
  enabled = true,
) {
  return useSnapshot(
    userId,
    accountId,
    chatId,
    'group',
    enabled && chatId.endsWith('@g.us'),
    groupSchema,
    (group) => group.id === chatId,
  );
}

export function useWhatsAppQuotedMessage(
  userId: string,
  accountId: string,
  chatId: string,
  messageId: string | undefined,
) {
  return useSnapshot(
    userId,
    accountId,
    chatId,
    `messages/${encodeURIComponent(messageId ?? '')}`,
    messageId !== undefined && !!messageId.trim(),
    whatsappMessageSchema,
    (message) => message.id === messageId && message.chatId === chatId,
  );
}
