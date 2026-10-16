import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button } from '@librechat/client';
import { Mic, Square } from 'lucide-react';
import useLocalize from '~/hooks/useLocalize';

export interface RecordProps {
  /** Include user, session generation, account and chat; change on owner retirement. */
  ownerKey: string;
  disabled?: boolean;
  onConfirm: (file: File) => void | Promise<void>;
}

type Phase = 'idle' | 'requesting' | 'recording' | 'stopping' | 'preview' | 'confirming';
interface Recording {
  retired: boolean;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  chunks: Blob[];
  file?: File;
  url?: string;
  player?: HTMLAudioElement;
}

const formats = [
  { mime: 'audio/ogg;codecs=opus', extension: 'ogg' },
  { mime: 'audio/mp4', extension: 'm4a' },
  { mime: 'audio/webm;codecs=opus', extension: 'webm' },
  { mime: 'audio/webm', extension: 'webm' },
];

function dispose(recording: Recording): string | undefined {
  recording.retired = true;
  const recorder = recording.recorder;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
  }
  let cleanupError: string | undefined;
  try {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  } catch (cause) {
    cleanupError =
      cause instanceof Error
        ? `WHATSAPP_RECORD_CLEANUP_FAILED: ${cause.message}`
        : 'WHATSAPP_RECORD_CLEANUP_FAILED';
  } finally {
    recording.stream?.getTracks().forEach((track) => track.stop());
    recording.stream = undefined;
    const player = recording.player;
    if (player && player.getAttribute('src') === recording.url) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    if (recording.url) URL.revokeObjectURL(recording.url);
    recording.url = undefined;
    recording.file = undefined;
    recording.chunks = [];
  }
  return cleanupError;
}

export default function Record(props: RecordProps) {
  return <Recorder key={props.ownerKey} {...props} />;
}

function Recorder({ ownerKey, disabled = false, onConfirm }: RecordProps) {
  const localize = useLocalize();
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const attempt = useRef<Recording>();
  const phaseRef = useRef<Phase>('idle');
  const audio = useRef<HTMLAudioElement>(null);
  const mounted = useRef(false);
  const blocked = useRef(disabled);
  blocked.current = disabled;

  const current = (recording: Recording) =>
    mounted.current && !blocked.current && attempt.current === recording && !recording.retired;
  const failure = (recording: Recording, reason: string) => {
    if (!current(recording)) return;
    const cleanupError = dispose(recording);
    attempt.current = undefined;
    setPreview(undefined);
    setPhase('idle');
    setError(cleanupError ? `${reason}; ${cleanupError}` : reason);
  };
  const cancel = useCallback(() => {
    const cleanupError = attempt.current ? dispose(attempt.current) : undefined;
    attempt.current = undefined;
    phaseRef.current = 'idle';
    setPreview(undefined);
    setError(cleanupError);
    setPhase('idle');
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (attempt.current && dispose(attempt.current))
        console.error('WHATSAPP_RECORD_CLEANUP_FAILED');
      attempt.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);
  useEffect(() => {
    if (attempt.current && preview) attempt.current.player = audio.current ?? undefined;
  }, [preview]);

  const start = async () => {
    if (blocked.current || attempt.current || !mounted.current) return;
    setError(undefined);
    if (
      !ownerKey.trim() ||
      typeof MediaRecorder === 'undefined' ||
      typeof MediaRecorder.isTypeSupported !== 'function' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setError('WHATSAPP_RECORD_UNSUPPORTED');
      return;
    }
    const recording: Recording = { retired: false, chunks: [] };
    attempt.current = recording;
    setPhase('requesting');
    try {
      const format = formats.find(({ mime }) => MediaRecorder.isTypeSupported(mime));
      if (!format) throw new Error('WHATSAPP_RECORD_MIME_UNSUPPORTED');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!current(recording)) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recording.stream = stream;
      const recorder = new MediaRecorder(stream, { mimeType: format.mime });
      recording.recorder = recorder;
      const actualFormat = formats.find(
        ({ mime }) => mime.split(';')[0] === recorder.mimeType.split(';')[0],
      );
      if (!actualFormat) throw new Error('WHATSAPP_RECORD_MIME_INVALID');
      recorder.ondataavailable = (event) => {
        if (current(recording) && event.data.size > 0) recording.chunks.push(event.data);
      };
      recorder.onerror = () => failure(recording, 'WHATSAPP_RECORD_FAILED');
      recorder.onstop = () => {
        if (!current(recording)) return;
        if (phaseRef.current !== 'stopping') {
          failure(recording, 'WHATSAPP_RECORD_INTERRUPTED');
          return;
        }
        try {
          const file = new File(recording.chunks, `voice-${Date.now()}.${actualFormat.extension}`, {
            type: recorder.mimeType,
          });
          if (!file.size) throw new Error('WHATSAPP_RECORD_EMPTY');
          recording.file = file;
          recording.url = URL.createObjectURL(file);
          recording.chunks = [];
          setPreview(recording.url);
          setPhase('preview');
        } catch (cause) {
          failure(recording, cause instanceof Error ? cause.message : 'WHATSAPP_RECORD_FAILED');
        } finally {
          stream.getTracks().forEach((track) => track.stop());
          recording.stream = undefined;
        }
      };
      recorder.start();
      phaseRef.current = 'recording';
      setPhase('recording');
    } catch (cause) {
      failure(recording, cause instanceof Error ? cause.message : 'WHATSAPP_RECORD_FAILED');
    }
  };
  const stop = () => {
    const recording = attempt.current;
    if (!recording || !current(recording) || phaseRef.current !== 'recording') return;
    phaseRef.current = 'stopping';
    setPhase('stopping');
    try {
      if (!recording.recorder || recording.recorder.state !== 'recording')
        throw new Error('WHATSAPP_RECORD_INTERRUPTED');
      recording.recorder.stop();
    } catch (cause) {
      failure(recording, cause instanceof Error ? cause.message : 'WHATSAPP_RECORD_FAILED');
    } finally {
      recording.stream?.getTracks().forEach((track) => track.stop());
      recording.stream = undefined;
    }
  };
  const confirm = async () => {
    const recording = attempt.current;
    if (!recording || !current(recording) || !recording.file || phaseRef.current === 'confirming')
      return;
    phaseRef.current = 'confirming';
    setPhase('confirming');
    setError(undefined);
    try {
      await onConfirm(recording.file);
      if (current(recording)) cancel();
    } catch (cause) {
      if (!current(recording)) return;
      phaseRef.current = 'preview';
      setPhase('preview');
      setError(cause instanceof Error ? cause.message : 'WHATSAPP_RECORD_CONFIRM_FAILED');
    }
  };
  const busy = phase === 'requesting' || phase === 'stopping' || phase === 'confirming';
  const previewRecording = attempt.current;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-secondary">
      {error && (
        <Alert variant="error" className="w-full">
          {localize('com_ui_leaf_operation_failed', { context: 'whatsapp_record' })}
          <details>
            <summary>{localize('com_ui_error_details')}</summary>
            <p className="break-words">{error}</p>
          </details>
        </Alert>
      )}
      {phase === 'idle' && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="h-8 w-8"
          disabled={disabled}
          aria-label={localize('com_ui_use_micrphone', { context: 'whatsapp_record' })}
          onClick={() => void start()}
        >
          <Mic aria-hidden="true" className="size-4" />
        </Button>
      )}
      {phase === 'recording' && (
        <>
          <span role="status">
            {localize('com_ui_use_micrphone', { context: 'whatsapp_recording' })}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 text-xs"
            disabled={disabled}
            onClick={stop}
          >
            <Square aria-hidden="true" className="size-4" />
            {localize('com_ui_stop', { context: 'whatsapp_record' })}
          </Button>
        </>
      )}
      {busy && <span role="status">{localize('com_ui_loading')}</span>}
      {preview && (
        <>
          {/* No verified transcript exists for a local recording. */}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio
            ref={audio}
            src={preview}
            controls
            preload="none"
            className="h-8 w-64 max-w-full"
            aria-label={localize('com_ui_preview', { context: 'whatsapp_record' })}
            onError={(event) => {
              if (
                previewRecording &&
                previewRecording.url === preview &&
                event.currentTarget.getAttribute('src') === preview
              )
                failure(previewRecording, 'WHATSAPP_RECORD_PREVIEW_FAILED');
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 text-xs"
            disabled={disabled || busy}
            onClick={() => void confirm()}
          >
            {localize('com_ui_confirm', { context: 'whatsapp_record' })}
          </Button>
        </>
      )}
      {phase !== 'idle' && (
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={cancel}>
          {localize('com_ui_cancel')}
        </Button>
      )}
    </div>
  );
}
