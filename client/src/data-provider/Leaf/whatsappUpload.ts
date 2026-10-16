import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { request } from 'librechat-data-provider';
import { useMutation } from '@tanstack/react-query';
import type { WhatsAppUploadResult } from '../../../../packages/data-provider/src/whatsappSend';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';

export const whatsappUploadProofKey = (
  scopeKey: readonly unknown[],
  chatId: string,
  uploadId: string,
) => [...scopeKey, 'verified-upload', chatId, uploadId];

const uploadSchema: z.ZodType<WhatsAppUploadResult> = z
  .object({
    uploadId: z
      .string()
      .min(1)
      .refine((value) => value === value.trim()),
    chatId: z
      .string()
      .min(1)
      .refine((value) => value === value.trim()),
    filename: z
      .string()
      .min(1)
      .refine((value) => !!value.trim()),
    mimeType: z
      .string()
      .min(1)
      .refine((value) => value === value.trim()),
    byteLength: z.number().int().positive().safe(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export function useWhatsAppUpload(userId: string, accountId: string, chatId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const identity = JSON.stringify([userId, scope.session.generation, accountId, chatId]);
  const lifetime = useMemo(
    () => ({
      identity,
      retired: false,
      sequence: 0,
      controller: undefined as AbortController | undefined,
    }),
    [identity],
  );
  const check = (sequence: number) => {
    scope.check();
    if (lifetime.retired || lifetime.sequence !== sequence || lifetime.controller?.signal.aborted)
      throw new Error('WHATSAPP_UPLOAD_RETIRED');
    if (!accountId.trim() || !chatId.trim()) throw new Error('WHATSAPP_UPLOAD_SCOPE_INVALID');
  };
  const mutation = useMutation<WhatsAppUploadResult, Error, { file: File; sequence: number }>(
    async ({ file, sequence }) => {
      check(sequence);
      if (!file.name.trim() || file.size === 0) throw new Error('WHATSAPP_UPLOAD_INPUT_INVALID');
      const body = new FormData();
      body.append('file', file, 'payload');
      body.append('chatId', chatId);
      body.append('filenameUTF8', JSON.stringify(file.name));
      const response = await request.postMultiPart(
        `${whatsappAccountUrl(accountId)}/uploads`,
        body,
        {
          signal: lifetime.controller?.signal,
        },
      );
      check(sequence);
      const result = uploadSchema.parse(response);
      if (
        result.chatId !== chatId ||
        result.filename !== file.name ||
        result.byteLength !== file.size ||
        Date.parse(result.expiresAt) <= Date.now()
      )
        throw new Error('WHATSAPP_UPLOAD_RESPONSE_INVALID');
      scope.queryClient.setQueryData(
        whatsappUploadProofKey(scope.key, chatId, result.uploadId),
        result,
      );
      return result;
    },
    { retry: false },
  );
  const { reset } = mutation;
  useEffect(() => {
    lifetime.retired = false;
    reset();
    return () => {
      lifetime.retired = true;
      lifetime.sequence += 1;
      lifetime.controller?.abort();
    };
  }, [lifetime, reset]);
  useEffect(() => {
    if (scope.active) return;
    lifetime.sequence += 1;
    lifetime.controller?.abort();
    reset();
  }, [scope.active, lifetime, reset]);
  return {
    isLoading: mutation.isLoading,
    error: scope.active ? mutation.error : undefined,
    upload: (file: File) => {
      check(lifetime.sequence);
      if (lifetime.controller && !lifetime.controller.signal.aborted)
        throw new Error('WHATSAPP_UPLOAD_BUSY');
      lifetime.controller = new AbortController();
      const sequence = ++lifetime.sequence;
      return mutation.mutateAsync({ file, sequence }).finally(() => {
        if (lifetime.sequence === sequence) lifetime.controller = undefined;
      });
    },
    cancel: () => {
      check(lifetime.sequence);
      lifetime.sequence += 1;
      lifetime.controller?.abort();
      reset();
    },
  };
}
