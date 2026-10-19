import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { Button } from '@librechat/client';
import { useMutation } from '@tanstack/react-query';
import { request, apiBaseUrl } from 'librechat-data-provider';
import type { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import useLocalize from '~/hooks/useLocalize';

const response = z.object({ text: z.string().min(1) }).strict();
const safeTranscriptionErrorCodes = new Set(['WHATSAPP_SOURCE_UNAVAILABLE']);
const extensions: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/flac': 'flac',
};

export default function Transcribe({
  media,
  accountId,
}: {
  media: ReturnType<typeof useWhatsAppMedia>;
  accountId: string;
}) {
  const localize = useLocalize();
  const [requested, setRequested] = useState(false);
  const busy = useRef(false);
  const [retrievalError, setRetrievalError] = useState<Error>();
  const controller = useRef<AbortController>();
  const alive = useRef(true);
  const current = useRef(media.isCurrent);
  current.current = media.isCurrent;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!media.active) controller.current?.abort();
  }, [media.active]);
  const mutation = useMutation<string, Error, Blob>(
    async (blob) => {
      const checkOwner = current.current;
      const abort = new AbortController();
      controller.current = abort;
      const check = () => {
        if (!alive.current || !checkOwner() || abort.signal.aborted)
          throw new Error('WHATSAPP_TRANSCRIPTION_RETIRED');
      };
      check();
      const extension = extensions[blob.type.split(';')[0].trim()];
      if (!extension || !blob.size) throw new Error('WHATSAPP_AUDIO_TYPE_UNSUPPORTED');
      const body = new FormData();
      body.append('audio', blob, `voice-${crypto.randomUUID()}.${extension}`);
      const result = response.parse(
        await request.postMultiPart(
          `${apiBaseUrl()}/api/files/speech/whatsapp/${encodeURIComponent(accountId)}/stt`,
          body,
          { signal: abort.signal },
        ),
      );
      check();
      if (!result.text.trim()) throw new Error('WHATSAPP_TRANSCRIPT_EMPTY');
      return result.text;
    },
    { retry: false },
  );
  const transcribe = async () => {
    if (!media.isCurrent() || busy.current) return;
    busy.current = true;
    setRequested(true);
    mutation.reset();
    setRetrievalError(undefined);
    try {
      const original = media.data ?? (await media.download.retrieve());
      if (!alive.current || !media.isCurrent()) return;
      await mutation.mutateAsync(original);
    } catch (cause) {
      if (alive.current && media.isCurrent())
        setRetrievalError(
          cause instanceof Error ? cause : new Error('WHATSAPP_TRANSCRIPTION_FAILED'),
        );
    } finally {
      busy.current = false;
      if (alive.current && media.isCurrent()) setRequested(false);
    }
  };
  if (!media.active) return null;
  const pending = requested || mutation.isLoading;
  const error = mutation.error ?? retrievalError;
  const responseErrorCode =
    isAxiosError<{ error_code?: string }>(error) &&
    typeof error.response?.data?.error_code === 'string'
      ? error.response.data.error_code
      : undefined;
  const safeErrorCode =
    responseErrorCode && safeTranscriptionErrorCodes.has(responseErrorCode)
      ? responseErrorCode
      : error && safeTranscriptionErrorCodes.has(error.message)
        ? error.message
        : null;
  return (
    <div className="text-text-secondary min-w-0 space-y-1 text-xs">
      <Button
        variant="ghost"
        size="xs"
        disabled={pending}
        aria-busy={pending}
        onClick={() => void transcribe()}
      >
        {localize(pending ? 'com_ui_loading' : 'com_ui_whatsapp_transcribe')}
      </Button>
      {error && (
        <div role="alert">
          <p>{localize('com_ui_whatsapp_transcribe_failed')}</p>
          {safeErrorCode && (
            <details>
              <summary>{localize('com_ui_whatsapp_error_details')}</summary>
              <p>{safeErrorCode}</p>
            </details>
          )}
        </div>
      )}
      {mutation.data && (
        <div className="space-y-1">
          <p>{localize('com_ui_whatsapp_transcript_label')}</p>
          <p className="text-text-primary whitespace-pre-wrap break-words">{mutation.data}</p>
        </div>
      )}
    </div>
  );
}
