import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  leafPrivateEmailConnect,
  leafPrivateEmailMailboxes,
  leafPrivateEmailStatus,
  leafPrivateEmailSignInTicket,
  request,
  getPrivateEmailReviewMode,
  updatePrivateEmailReviewMode,
  MutationKeys,
} from 'librechat-data-provider';
import type {
  PrivateEmailConnectRequest,
  PrivateEmailConnectResponse,
  PrivateEmailMailboxListResponse,
  PrivateEmailStatusResponse,
  PrivateEmailSignInTicketRequest,
  PrivateEmailSignInTicketResponse,
  PrivateEmailReviewMode,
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

export function usePrivateEmailReviewMode(userId: string | undefined, mailboxId: string) {
  const queryClient = useQueryClient();
  const key = [QueryKeys.leafPrivateEmailReviewMode, userId, mailboxId];
  const query = useQuery(key, () => getPrivateEmailReviewMode(mailboxId), {
    enabled: !!userId && !!mailboxId,
    retry: false,
    cacheTime: 0,
    refetchOnWindowFocus: false,
  });
  const mutation = useMutation({
    mutationKey: [MutationKeys.leafPrivateEmailReviewMode, userId, mailboxId],
    mutationFn: (mode: PrivateEmailReviewMode) => updatePrivateEmailReviewMode(mailboxId, mode),
    onSuccess: () => queryClient.invalidateQueries(key),
    retry: false,
  });
  return { query, mutation };
}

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

export function usePrivateEmailSignInTicket() {
  return useMutation<PrivateEmailSignInTicketResponse, Error, PrivateEmailSignInTicketRequest>(
    [MutationKeys.leafEmailSignInTicket],
    (input) => request.post(leafPrivateEmailSignInTicket(), input),
  );
}
