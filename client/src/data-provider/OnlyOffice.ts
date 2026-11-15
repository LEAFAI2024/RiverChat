import { useMutation, useQuery } from '@tanstack/react-query';
import {
  MutationKeys,
  QueryKeys,
  createOnlyOfficeSession,
  getOnlyOfficeEditedCopies,
  getOnlyOfficeSession,
  saveOnlyOfficeSession,
} from 'librechat-data-provider';

export function useCreateOnlyOfficeSession() {
  return useMutation({
    mutationKey: [MutationKeys.createOnlyOfficeSession],
    mutationFn: createOnlyOfficeSession,
  });
}

export function useSaveOnlyOfficeSession() {
  return useMutation({
    mutationKey: [MutationKeys.saveOnlyOfficeSession],
    mutationFn: saveOnlyOfficeSession,
  });
}

export function useOnlyOfficeSession(
  sessionId?: string,
  options: { pollWhileOpen?: boolean } = {},
) {
  return useQuery({
    queryKey: [QueryKeys.onlyOfficeSession, sessionId],
    queryFn: () => getOnlyOfficeSession(sessionId ?? ''),
    enabled: !!sessionId,
    refetchInterval: (data) =>
      (options.pollWhileOpen ?? true) && data?.state === 'open' ? 1_500 : false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

export function useOnlyOfficeEditedCopies(
  sourceFileId?: string,
  conversationId?: string,
  userId?: string,
  options: { enabled?: boolean; refetchInterval?: number | false } = {},
) {
  return useQuery({
    queryKey: [QueryKeys.onlyOfficeEditedCopies, userId, sourceFileId, conversationId],
    queryFn: () => getOnlyOfficeEditedCopies(sourceFileId ?? '', conversationId ?? ''),
    enabled: !!userId && !!sourceFileId && !!conversationId && (options.enabled ?? true),
    refetchInterval: options.refetchInterval ?? false,
    refetchOnWindowFocus: true,
    refetchOnMount: 'always',
    staleTime: 0,
  });
}
