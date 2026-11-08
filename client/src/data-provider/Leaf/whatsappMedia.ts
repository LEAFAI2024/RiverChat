import { useEffect, useRef } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { request } from 'librechat-data-provider';
import { useMutation, useQuery } from '@tanstack/react-query';
import { connectionSchema, useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';
import { isLeafSessionCurrent } from './session';

const MEDIA_REQUEST_TIMEOUT_MS = 50_000;

// Automatic previews share the account's single provider store. Do not race
// uncached downloads against each other or a receiver that is still resuming.
const previews = new Map<string, Promise<void>>();
async function serialPreview(account: string, run: () => Promise<void>) {
  const previous = previews.get(account) ?? Promise.resolve();
  const current = previous.then(run);
  // This tail only releases the queue; each caller still receives its real error.
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  previews.set(account, tail);
  try {
    await current;
  } finally {
    if (previews.get(account) === tail) previews.delete(account);
  }
}

export function useWhatsAppMedia(
  userId: string,
  accountId: string,
  chatId: string,
  messageId: string,
  options: { enabled?: boolean; automatic?: boolean; lazy?: boolean; filename?: string } = {},
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const baseKey = [...scope.key, 'media', chatId, messageId, options.filename ?? null];
  const ownerKey = JSON.stringify(baseKey);
  const currentOwner = useRef<{
    key: string;
    version: number;
    mounted: boolean;
    connectionRead?: AbortController;
    downloadRequest?: AbortController;
    binaryRead?: AbortController;
  }>({ key: ownerKey, version: 0, mounted: true });
  if (currentOwner.current.key !== ownerKey)
    currentOwner.current = {
      key: ownerKey,
      version: currentOwner.current.version + 1,
      mounted: true,
    };
  const lifetime = currentOwner.current;
  const enabled = useRef(options.enabled !== false);
  enabled.current = options.enabled !== false;
  useEffect(() => {
    lifetime.mounted = true;
    return () => {
      lifetime.mounted = false;
      lifetime.connectionRead?.abort();
      lifetime.downloadRequest?.abort();
      lifetime.binaryRead?.abort();
    };
  }, [lifetime]);
  useEffect(() => {
    if (options.enabled === false) {
      lifetime.connectionRead?.abort();
      lifetime.downloadRequest?.abort();
      lifetime.binaryRead?.abort();
    }
  }, [options.enabled, lifetime]);
  const key = [...baseKey, lifetime.version];
  const owner = JSON.stringify(key);
  const check = () => {
    scope.check();
    if (currentOwner.current !== lifetime || !lifetime.mounted)
      throw new Error('LEAF_CACHE_LOCKED');
  };
  const url = `${whatsappAccountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/media`;
  const query = useQuery<Blob, Error>(
    key,
    async ({ signal }) => {
      check();
      const controller = options.lazy ? new AbortController() : undefined;
      const abort = () => controller?.abort();
      if (controller) {
        lifetime.binaryRead = controller;
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) controller.abort();
      }
      const checkRead = () => {
        check();
        if (signal?.aborted || controller?.signal.aborted) throw new Error('WHATSAPP_READ_RETIRED');
      };
      let blob: Blob;
      try {
        checkRead();
        blob = await request.get<Blob>(url, {
          responseType: 'blob',
          timeout: MEDIA_REQUEST_TIMEOUT_MS,
          signal: controller?.signal ?? signal,
        });
      } catch (error) {
        checkRead();
        if (!isAxiosError<Blob>(error) || !(error.response?.data instanceof Blob)) throw error;
        if (error.response.data.type.split(';')[0].trim() !== 'application/json')
          throw new Error('WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID');
        const raw = await error.response.data.text();
        checkRead();
        let failure: { success: false; error_code: string; write_allowed: false };
        try {
          failure = z
            .object({
              success: z.literal(false),
              error_code: z.string().min(1),
              write_allowed: z.literal(false),
            })
            .strict()
            .parse(JSON.parse(raw));
        } catch {
          throw new Error('WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID');
        }
        if (failure.error_code === 'WHATSAPP_MEDIA_NOT_DOWNLOADED' && error.response.status !== 503)
          throw new Error('WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID');
        throw new Error(failure.error_code);
      } finally {
        if (controller) {
          signal?.removeEventListener('abort', abort);
          if (lifetime.binaryRead === controller) lifetime.binaryRead = undefined;
        }
      }
      checkRead();
      const mime = blob instanceof Blob ? blob.type.split(';')[0].trim() : '';
      const filename = options.filename?.toLowerCase() ?? '';
      const expectedTextKeyType =
        (mime === 'application/octet-stream' && filename.endsWith('.pem')) ||
        (mime === 'application/x-putty-private-key' && filename.endsWith('.ppk'));
      if (
        !(blob instanceof Blob) ||
        !blob.size ||
        (!expectedTextKeyType &&
          ![
            'image/jpeg',
            'image/png',
            'image/webp',
            'image/gif',
            'audio/ogg',
            'audio/mpeg',
            'audio/mp4',
            'audio/wav',
            'video/mp4',
            'video/webm',
            'application/pdf',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'text/plain',
            'text/csv',
            'text/markdown',
          ].includes(mime))
      )
        throw new Error('WHATSAPP_MEDIA_RESPONSE_INVALID');
      return blob;
    },
    {
      enabled: scope.active && options.enabled !== false && !options.lazy,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  const download = useMutation<void, Error, string>(async (requestedOwner) => {
    check();
    if (requestedOwner !== owner) throw new Error('LEAF_CACHE_LOCKED');
    const retrieve = async () => {
      check();
      if (options.automatic) {
        const deadline = Date.now() + 15000;
        for (;;) {
          check();
          if (!enabled.current) throw new Error('WHATSAPP_READ_RETIRED');
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error('WHATSAPP_MEDIA_RECEIVER_RUNNING');
          const controller = new AbortController();
          lifetime.connectionRead = controller;
          let raw: unknown;
          try {
            raw = await request.get(`${whatsappAccountUrl(accountId)}/connection`, {
              signal: controller.signal,
              timeout: remaining,
            });
          } catch (error) {
            check();
            if (controller.signal.aborted || !enabled.current)
              throw new Error('WHATSAPP_READ_RETIRED');
            throw error;
          } finally {
            if (lifetime.connectionRead === controller) lifetime.connectionRead = undefined;
          }
          const response = z.object({ connection: connectionSchema }).strict().parse(raw);
          check();
          if (controller.signal.aborted || !enabled.current)
            throw new Error('WHATSAPP_READ_RETIRED');
          if (Date.now() >= deadline) throw new Error('WHATSAPP_MEDIA_RECEIVER_RUNNING');
          const connection = response.connection;
          if (connection.accountId !== accountId)
            throw new Error('WHATSAPP_CONNECTION_RESPONSE_INVALID');
          if (!connection.desiredRunning || connection.verifiedConnected) break;
          if (!['pairing', 'reconnecting', 'stopping'].includes(connection.phase))
            throw new Error(connection.errorCode ?? 'WHATSAPP_MEDIA_RECEIVER_RUNNING');
          await new Promise<void>((resolve) => setTimeout(resolve, 500));
        }
      }
      let response: { available: true };
      // Automatic previews are still owned by the visible message component.
      // Abort their provider request when that owner retires, rather than
      // leaving a stale POST running after the message scrolls out of view.
      const controller = new AbortController();
      lifetime.downloadRequest = controller;
      try {
        response = await request.post(
          url,
          {},
          {
            timeout: MEDIA_REQUEST_TIMEOUT_MS,
            signal: controller.signal,
          },
        );
      } catch (error) {
        check();
        if (controller.signal.aborted || !enabled.current) throw new Error('WHATSAPP_READ_RETIRED');
        if (!isAxiosError(error) || !error.response) throw error;
        const failure = z
          .object({
            success: z.literal(false),
            error_code: z.string().min(1),
            write_allowed: z.literal(false),
          })
          .strict()
          .safeParse(error.response.data);
        if (
          !failure.success ||
          error.response.status < 400 ||
          error.response.status > 599 ||
          (failure.data.error_code === 'WHATSAPP_MEDIA_RECEIVER_RUNNING' &&
            error.response.status !== 409)
        )
          throw new Error('WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID');
        throw new Error(failure.data.error_code);
      } finally {
        if (lifetime.downloadRequest === controller) lifetime.downloadRequest = undefined;
      }
      check();
      z.object({ available: z.literal(true) })
        .strict()
        .parse(response);
      check();
      if (options.lazy) await query.refetch({ throwOnError: true });
      else await scope.queryClient.invalidateQueries(key);
      check();
    };
    if (options.automatic) {
      try {
        await serialPreview(JSON.stringify(scope.key), retrieve);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === 'WHATSAPP_READ_RETIRED' &&
          currentOwner.current === lifetime
        )
          automaticOwner.current = undefined;
        throw error;
      }
    } else await retrieve();
  });
  const automaticOwner = useRef<string>();
  const { refetch: readCachedMedia } = query;
  const { error: downloadError, reset: resetDownload } = download;
  useEffect(() => {
    if (
      !options.automatic ||
      options.enabled === false ||
      !scope.active ||
      !downloadError ||
      !['WHATSAPP_MEDIA_PROVIDER_FAILED', 'WHATSAPP_MEDIA_RECEIVER_RUNNING'].includes(
        downloadError.message,
      )
    )
      return;
    let retired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Another authorized reader may finish populating the cache after this
    // download fails. Reconcile reads only; never repeat the provider POST.
    const reconcile = async (attempt: number) => {
      if (retired || currentOwner.current !== lifetime || !lifetime.mounted) return;
      const result = await readCachedMedia();
      if (retired || currentOwner.current !== lifetime || !lifetime.mounted) return;
      if (result.isSuccess) {
        resetDownload();
        return;
      }
      if (result.error?.message !== 'WHATSAPP_MEDIA_NOT_DOWNLOADED' || attempt === 2) return;
      timer = setTimeout(() => void reconcile(attempt + 1), 2000 * (attempt + 1));
    };
    timer = setTimeout(() => void reconcile(0), 1000);
    return () => {
      retired = true;
      clearTimeout(timer);
    };
  }, [
    options.automatic,
    options.enabled,
    scope.active,
    owner,
    lifetime,
    downloadError,
    readCachedMedia,
    resetDownload,
  ]);
  const { mutate: retrievePreview, isLoading: retrievingPreview, error: previewError } = download;
  useEffect(() => {
    if (
      !options.automatic ||
      options.enabled === false ||
      !scope.active ||
      query.isFetching ||
      retrievingPreview ||
      query.error?.message !== 'WHATSAPP_MEDIA_NOT_DOWNLOADED' ||
      automaticOwner.current === owner
    )
      return;
    automaticOwner.current = owner;
    retrievePreview(owner);
  }, [
    options.automatic,
    options.enabled,
    scope.active,
    query.isFetching,
    query.error,
    owner,
    retrievePreview,
    retrievingPreview,
    previewError,
  ]);
  return {
    owner,
    isCurrent: () =>
      currentOwner.current === lifetime && lifetime.mounted && isLeafSessionCurrent(scope.session),
    active: scope.active,
    data: scope.active && !query.isError ? query.data : undefined,
    error: query.error,
    loading: query.isFetching,
    retry: () => {
      check();
      void query.refetch();
    },
    download: {
      ...download,
      error: download.variables === owner ? download.error : null,
      isLoading: download.variables === owner && download.isLoading,
      isSuccess: scope.active && download.variables === owner && download.isSuccess,
      isError: scope.active && download.variables === owner && download.isError,
      mutate: () => {
        check();
        download.mutate(owner);
      },
      retrieve: async () => {
        check();
        await download.mutateAsync(owner);
        check();
        const original = scope.queryClient.getQueryData<Blob>(key);
        if (!(original instanceof Blob) || !original.size)
          throw new Error('WHATSAPP_MEDIA_BINARY_INVALID');
        return original;
      },
    },
  };
}
