import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { logVoiceFailure } from './diagnostics';

/** Test-only observation of the existing remote stream; never owns its tracks. */
export function VoiceOutputCapture({
  audio,
  ready,
}: {
  audio: RefObject<HTMLAudioElement>;
  ready: boolean;
}) {
  const localize = useLocalize();
  const recorder = useRef<MediaRecorder>();
  const [capturing, setCapturing] = useState(false);
  const [result, setResult] = useState<string>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    if (!ready && recorder.current?.state === 'recording') recorder.current.stop();
  }, [ready]);
  useEffect(
    () => () => {
      const owned = recorder.current;
      if (!owned) return;
      owned.ondataavailable = null;
      owned.onstop = null;
      owned.onerror = null;
      if (owned.state !== 'inactive') owned.stop();
    },
    [],
  );
  useEffect(
    () => () => {
      if (result) URL.revokeObjectURL(result);
    },
    [result],
  );
  const report = (error: unknown) => {
    logVoiceFailure('media', error);
    setFailure(localize('com_ui_voice_failed'));
  };
  const start = () => {
    setFailure(undefined);
    setResult(undefined);
    try {
      const stream = audio.current?.srcObject;
      if (!(stream instanceof MediaStream)) throw new Error('VOICE_OUTPUT_NOT_ATTACHED');
      const tracks = stream.getAudioTracks();
      if (tracks.length !== 1 || tracks[0].readyState !== 'live')
        throw new Error('VOICE_OUTPUT_NOT_ATTACHED');
      if (!MediaRecorder.isTypeSupported('audio/webm;codecs=opus'))
        throw new Error('VOICE_OUTPUT_CAPTURE_UNSUPPORTED');
      const owned = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
      const chunks: Blob[] = [];
      let failed = false;
      owned.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      owned.onerror = () => {
        failed = true;
        report(new Error('VOICE_OUTPUT_CAPTURE_FAILED'));
        setCapturing(false);
      };
      owned.onstop = () => {
        if (recorder.current !== owned) return;
        recorder.current = undefined;
        setCapturing(false);
        const blob = new Blob(chunks, { type: owned.mimeType });
        if (!blob.size) {
          if (!failed) report(new Error('VOICE_OUTPUT_CAPTURE_EMPTY'));
          return;
        }
        setResult(URL.createObjectURL(blob));
        console.info(
          '[NaturalVoice] Output capture saved',
          JSON.stringify({
            timestamp: new Date().toISOString(),
            bytes: blob.size,
            mime_type: blob.type,
            complete: !failed,
          }),
        );
      };
      recorder.current = owned;
      owned.start();
      setCapturing(true);
      console.info('[NaturalVoice] Output capture started', new Date().toISOString());
    } catch (error) {
      report(error);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        disabled={!ready && !capturing}
        onClick={() => {
          if (capturing) recorder.current?.stop();
          else start();
        }}
      >
        {localize(capturing ? 'com_ui_voice_output_stop' : 'com_ui_voice_output_start')}
      </Button>
      {result && (
        <a href={result} download="riverchat-voice-output.webm">
          {localize('com_ui_voice_output_download')}
        </a>
      )}
      {failure && <p role="alert">{failure}</p>}
    </>
  );
}
