import { z } from 'zod';
import { QueryKeys, MutationKeys, request } from 'librechat-data-provider';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';

const schema = z.object({ mode: z.enum(['risk_policy', 'manual_review']) }).strict();
export type WhatsAppReviewMode = z.infer<typeof schema>['mode'];

export function useWhatsAppReviewMode(userId: string, accountId: string, enabled: boolean) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const key = [...scope.key, QueryKeys.whatsappReviewMode];
  const url = `${whatsappAccountUrl(accountId)}/ai-review-mode`;
  const query = useQuery(
    key,
    async () => {
      scope.check();
      const result = schema.parse(await request.get(url));
      scope.check();
      return result;
    },
    { enabled: scope.active && enabled, retry: false, cacheTime: 0 },
  );
  const mutation = useMutation({
    mutationKey: [MutationKeys.whatsappReviewMode, ...scope.key],
    mutationFn: async (mode: WhatsAppReviewMode) => {
      scope.check();
      const result = schema.parse(await request.patch(url, { mode }));
      scope.check();
      if (result.mode !== mode) throw new Error('WHATSAPP_REVIEW_PREFERENCE_INVALID');
      return result;
    },
    onSuccess: async () => {
      await scope.queryClient.invalidateQueries(key);
    },
  });
  return { query, mutation, active: scope.active };
}
