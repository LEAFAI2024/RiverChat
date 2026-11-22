import { useEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { useQueries } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, type WhatsAppAvatar } from 'librechat-data-provider';
import { useWhatsAppOwnerScope } from './whatsappConnection';

const avatarSchema: z.ZodType<WhatsAppAvatar> = z
  .object({
    chatId: z.string().min(1).max(256),
    dataUrl: z
      .string()
      .max(1_400_000)
      .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/)
      .optional(),
    errorCode: z
      .enum([
        'WHATSAPP_AVATAR_JID_UNSUPPORTED',
        'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING',
        'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE',
      ])
      .optional(),
  })
  .strict();
const responseSchema = z.object({ items: z.array(avatarSchema).max(50) }).strict();

export function useWhatsAppAvatars(
  userId: string,
  accountId: string,
  chatIds: readonly string[],
  enabled = true,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const chatIdentity = JSON.stringify([...new Set(chatIds)].filter(Boolean));
  const ids = useMemo(() => JSON.parse(chatIdentity) as string[], [chatIdentity]);
  const identity = JSON.stringify([userId, scope.session.generation, accountId]);
  const readable = scope.active && enabled && !!accountId.trim() && ids.length > 0;
  const batches = useMemo(
    () =>
      Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) =>
        ids.slice(index * 50, index * 50 + 50),
      ),
    [ids],
  );
  const queryKeys = useMemo(
    () =>
      batches.map((batch) =>
        DynamicQueryKeys.leafWhatsAppAvatars(userId, scope.session.generation, accountId, batch),
      ),
    [userId, scope.session.generation, accountId, batches],
  );
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const queries = useQueries({
    queries: batches.map((batch, index) => ({
      queryKey: queryKeys[index],
      queryFn: async ({ signal }: { signal?: AbortSignal }) => {
        const check = () => {
          scope.check();
          if (signal?.aborted || !current.current.readable || current.current.identity !== identity)
            throw new Error('WHATSAPP_AVATAR_READ_RETIRED');
        };
        check();
        const parsed = responseSchema.parse(
          await dataService.getWhatsAppAvatars(accountId, batch, signal),
        );
        check();
        if (
          parsed.items.length !== batch.length ||
          parsed.items.some((item, itemIndex) => item.chatId !== batch[itemIndex])
        )
          throw new Error('WHATSAPP_AVATAR_SCOPE_INVALID');
        const result = new Map<string, WhatsAppAvatar>();
        for (const item of parsed.items) result.set(item.chatId, item);
        return result;
      },
      enabled: readable,
      retry: false,
      staleTime: 30 * 60 * 1000,
      cacheTime: 30 * 60 * 1000,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  });
  const data = useMemo(() => {
    const result = new Map<string, string>();
    for (const query of queries)
      query.data?.forEach((avatar, chatId) => {
        if (avatar.dataUrl) result.set(chatId, avatar.dataUrl);
      });
    return result;
  }, [queries]);
  const unsupported = useMemo(() => {
    const result = new Set<string>();
    for (const query of queries)
      query.data?.forEach((avatar, chatId) => {
        if (avatar.errorCode === 'WHATSAPP_AVATAR_JID_UNSUPPORTED') result.add(chatId);
      });
    return result;
  }, [queries]);
  const noProfilePicture = useMemo(() => {
    const result = new Set<string>();
    for (const query of queries)
      query.data?.forEach((avatar, chatId) => {
        if (avatar.errorCode === 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING') result.add(chatId);
      });
    return result;
  }, [queries]);
  const error = queries.find((query) => query.isError)?.error ?? null;
  useEffect(() => {
    const avatarPrefix = ['leaf-whatsapp', userId, scope.session.generation, accountId, 'avatars'];
    if (!readable) void scope.queryClient.cancelQueries(avatarPrefix);
    return () => {
      void scope.queryClient.cancelQueries(avatarPrefix);
    };
  }, [scope.queryClient, userId, scope.session.generation, accountId, readable]);
  return {
    // A failed batch must not discard already-authorized avatar results from
    // other batches. The server still enforces account ownership per request.
    data: readable ? data : undefined,
    unsupported: readable ? unsupported : undefined,
    noProfilePicture: readable ? noProfilePicture : undefined,
    error: readable ? error : null,
    isLoading: readable && queries.some((query) => query.isLoading),
    refetch: () => Promise.all(queries.map((query) => query.refetch())),
  };
}
