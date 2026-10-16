import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { dataService } from 'librechat-data-provider';
import type { LeafDraft, LeafRoomRequest } from 'librechat-data-provider';
import { leafCache, leafOutbox } from './cache';
import { leafContextKey } from './hooks';
import type { LeafViewContext } from './hooks';
import { validateLocalRoom } from './context';

export function useLeafDrafts(accountId: string, ready: boolean) {
  const queryClient = useQueryClient();
  const key = [...leafContextKey(accountId), 'drafts'];
  const pendingKey = [...key, 'pending'];
  const saved = useQuery<LeafDraft[], Error>(
    key,
    async () => {
      try {
        const drafts = await dataService.getLeafDrafts();
        await leafCache.write(accountId, 'saved-drafts', drafts);
        return drafts;
      } catch (error) {
        if (!isAxiosError(error) || error.response) throw error;
        const cached = await leafCache.read<LeafDraft[]>(accountId, 'saved-drafts');
        if (cached === null) throw new Error('LEAF_DRAFTS_NOT_CACHED');
        return cached;
      }
    },
    {
      enabled: ready,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      cacheTime: 0,
      networkMode: 'always',
    },
  );
  const pending = useQuery(pendingKey, () => leafOutbox.pending(accountId), {
    enabled: ready,
    retry: false,
    cacheTime: 0,
    networkMode: 'always',
  });
  const save = useMutation(
    async ({ room, text }: { room: LeafRoomRequest; text: string }) => {
      const context = queryClient.getQueryData<LeafViewContext>(leafContextKey(accountId));
      if (!context || !leafCache.isUnlocked(accountId)) throw new Error('LEAF_CACHE_LOCKED');
      validateLocalRoom(context, room);
      const draft: LeafDraft = {
        id: crypto.randomUUID(),
        room,
        text,
        updatedAt: new Date().toISOString(),
      };
      await leafOutbox.enqueue(accountId, draft);
      await queryClient.invalidateQueries(pendingKey);
      return draft;
    },
    { networkMode: 'always' },
  );
  const upload = useMutation(() => leafOutbox.upload(accountId, dataService.upsertLeafDraft), {
    onSuccess: async () => {
      await queryClient.invalidateQueries(key);
    },
  });
  return { saved, pending, save, upload };
}
