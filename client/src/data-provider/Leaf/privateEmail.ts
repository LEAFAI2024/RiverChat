import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  leafPrivateEmailConnect,
  leafPrivateEmailMailboxes,
  leafPrivateEmailRead,
  leafPrivateEmailStatus,
  request,
} from 'librechat-data-provider';
import type {
  PrivateEmailConnectRequest,
  PrivateEmailConnectResponse,
  PrivateEmailMailboxListResponse,
  PrivateEmailStatusResponse,
  PrivateEmailReadRequest,
  PrivateEmailReadResponse,
} from 'librechat-data-provider';

const mailboxListSchema = z
  .object({
    mailboxes: z.array(
      z
        .object({
          id: z.string().regex(/^[a-f0-9]{24}$/),
          emailAddress: z.string().email(),
          authMode: z.enum(['password', 'oauth2']),
          active: z.literal(true),
          revision: z.number().int().positive(),
        })
        .strict(),
    ),
  })
  .strict();

const statusSchema = z.object({ configured: z.boolean() }).strict();

const headerSchema = z
  .object({
    uid: z.string().min(1),
    subject: z.string(),
    from: z.string(),
    to: z.string(),
    cc: z.string(),
    date: z.string(),
    size: z.number().int().nonnegative().nullable(),
    flags: z.array(z.string()),
  })
  .strict();

const emailDataSchema = z.union([
  z.object({ folders: z.array(z.string()) }).strict(),
  z
    .object({
      messages: z.array(headerSchema),
      page: z.number().int().positive(),
      limit: z.number().int().positive(),
    })
    .strict(),
  z.object({ messages: z.array(headerSchema), truncated: z.boolean() }).strict(),
  z
    .object({
      message: headerSchema,
      body: z.string(),
      bodyTruncated: z.boolean(),
      bodyUnavailable: z.boolean(),
      attachments: z.array(
        z
          .object({
            filename: z.string(),
            mimeType: z.string(),
            size: z.number().int().nonnegative().nullable(),
          })
          .strict(),
      ),
      attachmentsTruncated: z.boolean(),
    })
    .strict(),
]);

const readResponseSchema = z
  .object({
    data: emailDataSchema,
    source: z
      .object({
        classification: z.literal('private_personal'),
        tenantId: z.string().min(1),
        ownerUserId: z.string().min(1),
        mailboxId: z.string().regex(/^[a-f0-9]{24}$/),
        mailboxRevision: z.number().int().positive(),
        responseSha256: z.string().regex(/^[a-f0-9]{64}$/),
        folder: z.string().optional(),
        messageUid: z.string().optional(),
      })
      .strict(),
  })
  .strict();

export function usePrivateEmailMailboxes(userId: string | undefined, enabled = true) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => [QueryKeys.leafPrivateEmailMailboxes, userId], [userId]);
  const query = useQuery<PrivateEmailMailboxListResponse, Error>(
    queryKey,
    async () => mailboxListSchema.parse(await request.get(leafPrivateEmailMailboxes())),
    {
      enabled: enabled && !!userId,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  useEffect(() => () => queryClient.removeQueries(queryKey), [queryClient, queryKey]);
  return query;
}

export function usePrivateEmailStatus(userId: string | undefined, enabled = true) {
  const queryKey = useMemo(() => [QueryKeys.leafPrivateEmailStatus, userId], [userId]);
  return useQuery<PrivateEmailStatusResponse, Error>(
    queryKey,
    async () => statusSchema.parse(await request.get(leafPrivateEmailStatus())),
    {
      enabled: enabled && !!userId,
      retry: false,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  );
}

export function useConnectPrivateEmailMailbox(userId: string | undefined) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => [QueryKeys.leafPrivateEmailMailboxes, userId], [userId]);
  return useMutation<PrivateEmailConnectResponse, Error, PrivateEmailConnectRequest>(
    (input) => request.post(leafPrivateEmailConnect(), input),
    { onSuccess: () => queryClient.invalidateQueries(queryKey) },
  );
}

export function usePrivateEmailRead(
  userId: string | undefined,
  mailboxId: string | undefined,
  input: PrivateEmailReadRequest | undefined,
  enabled = true,
) {
  const queryClient = useQueryClient();
  const operation = input?.operation;
  const folder = input && 'folder' in input ? input.folder : undefined;
  const queryText = input && 'query' in input ? input.query : undefined;
  const uid = input && 'uid' in input ? input.uid : undefined;
  const queryKey = useMemo(
    () => [QueryKeys.leafPrivateEmailRead, userId, mailboxId, operation, folder, queryText, uid],
    [userId, mailboxId, operation, folder, queryText, uid],
  );
  const query = useQuery<PrivateEmailReadResponse, Error>(
    queryKey,
    async () => {
      if (!mailboxId || !input) throw new Error('EMAIL_MAILBOX_SELECTION_REQUIRED');
      const response: unknown = await request.post(leafPrivateEmailRead(), input, {
        headers: { 'X-Leaf-Private-Mailbox-Id': mailboxId },
      });
      const parsed = readResponseSchema.parse(response);
      if (parsed.source.mailboxId !== mailboxId) throw new Error('EMAIL_RESPONSE_OWNER_MISMATCH');
      return parsed;
    },
    {
      enabled: enabled && !!userId && !!mailboxId && !!input,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  useEffect(() => () => queryClient.removeQueries(queryKey), [queryClient, queryKey]);
  return query;
}
