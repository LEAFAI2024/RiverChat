import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw } from 'lucide-react';
import {
  Button,
  OGDialog as Dialog,
  OGDialogContent as DialogContent,
  OGDialogTitle as DialogTitle,
} from '@librechat/client';
import { useLocalize } from '~/hooks';

type CameraCaptureDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCapture: (file: File) => void;
};

type CameraError = 'unsupported' | 'denied' | 'missing' | 'unavailable' | 'capture';

function getCameraError(name: string): CameraError {
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing';
  return 'unavailable';
}

export default function CameraCaptureDialog({
  open,
  onOpenChange,
  onCapture,
}: CameraCaptureDialogProps) {
  const localize = useLocalize();
  const videoRef = useRef<HTMLVideoElement>(null);
  const captureIdRef = useRef(0);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<CameraError | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let cameraStream: MediaStream | null = null;
    setError(null);
    setStream(null);
    setVideoReady(false);
    setCapturing(false);

    if (!navigator.mediaDevices?.getUserMedia) {
      setError('unsupported');
      return;
    }

    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((result) => {
        cameraStream = result;
        if (!active) {
          result.getTracks().forEach((track) => track.stop());
          return;
        }
        setStream(result);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const name = cause instanceof DOMException ? cause.name : '';
        setError(getCameraError(name));
      });

    return () => {
      active = false;
      captureIdRef.current += 1;
      cameraStream?.getTracks().forEach((track) => track.stop());
    };
  }, [open, retry]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      captureIdRef.current += 1;
      setCapturing(false);
    }
    onOpenChange(nextOpen);
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    if (
      !videoReady ||
      !video ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      setError('capture');
      return;
    }
    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      setError('capture');
      return;
    }
    const captureId = ++captureIdRef.current;
    setCapturing(true);
    canvas.toBlob(
      (blob) => {
        if (captureIdRef.current !== captureId) return;
        setCapturing(false);
        if (!blob) {
          setError('capture');
          return;
        }
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        onCapture(new File([blob], `photo-${timestamp}.jpg`, { type: 'image/jpeg' }));
        handleOpenChange(false);
      },
      'image/jpeg',
      0.92,
    );
  };

  let errorCopy: string | null = null;
  if (error === 'unsupported') errorCopy = localize('com_ui_camera_unsupported');
  if (error === 'denied') errorCopy = localize('com_ui_camera_denied');
  if (error === 'missing') errorCopy = localize('com_ui_camera_missing');
  if (error === 'unavailable') errorCopy = localize('com_ui_camera_unavailable');
  if (error === 'capture') errorCopy = localize('com_ui_camera_capture_failed');

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="w-[calc(100vw-1rem)] max-w-2xl overflow-hidden p-0 sm:w-[calc(100vw-2rem)]"
      >
        <div className="bg-surface-dialog text-text-primary border-border-light rounded-theme-surface flex w-full flex-col overflow-hidden border-(length:--theme-dialog-stroke)">
          <header className="border-border-medium flex items-center justify-between gap-3 border-b p-4">
            <DialogTitle>{localize('com_ui_camera_title')}</DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={localize('com_ui_cancel')}
              onClick={() => handleOpenChange(false)}
            >
              <span aria-hidden="true">×</span>
            </Button>
          </header>
          <div className="bg-surface-secondary flex min-h-56 items-center justify-center p-3 sm:min-h-80">
            {stream != null ? (
              <div className="flex w-full flex-col items-center gap-3">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  aria-label={localize('com_ui_camera_preview')}
                  onLoadedData={(event) => {
                    setVideoReady(
                      event.currentTarget.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
                        event.currentTarget.videoWidth > 0 &&
                        event.currentTarget.videoHeight > 0,
                    );
                  }}
                  className="max-h-[65dvh] w-full rounded-md object-contain"
                />
                {error === 'capture' && (
                  <p role="alert" className="text-status-error text-sm">
                    {localize('com_ui_camera_capture_failed')}
                  </p>
                )}
              </div>
            ) : (
              <div className="text-text-primary flex flex-col items-center gap-4 text-center">
                {errorCopy != null ? (
                  <>
                    <p role="alert" className="max-w-md">
                      {errorCopy}
                    </p>
                    {error !== 'unsupported' && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setRetry((n) => n + 1)}
                      >
                        <RotateCcw className="mr-2 size-4" aria-hidden="true" />
                        {localize('com_ui_retry')}
                      </Button>
                    )}
                  </>
                ) : (
                  <p role="status">{localize('com_ui_camera_starting')}</p>
                )}
              </div>
            )}
          </div>
          <footer className="flex justify-end gap-2 p-4">
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="button"
              onClick={capturePhoto}
              disabled={!stream || !videoReady || capturing}
            >
              <Camera className="mr-2 size-4" aria-hidden="true" />
              {localize('com_ui_camera_capture')}
            </Button>
          </footer>
        </div>
      </DialogContent>
    </Dialog>
  );
}
