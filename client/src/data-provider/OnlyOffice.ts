import { useMutation, useQuery } from '@tanstack/react-query';
import {
  MutationKeys,
  QueryKeys,
  createOnlyOfficeSession,
  getOnlyOfficeSession,
} from 'librechat-data-provider';

export function useCreateOnlyOfficeSession() {
  return useMutation({
    mutationKey: [MutationKeys.createOnlyOfficeSession],
    mutationFn: createOnlyOfficeSession,
  });
}

export function useOnlyOfficeSession(sessionId?: string) {
  return useQuery({
    queryKey: [QueryKeys.onlyOfficeSession, sessionId],
    queryFn: () => getOnlyOfficeSession(sessionId ?? ''),
    enabled: !!sessionId,
    refetchInterval: (data) => (data?.state === 'open' ? 1_500 : false),
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}
