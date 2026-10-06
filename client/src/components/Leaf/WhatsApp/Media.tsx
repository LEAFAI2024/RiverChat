import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogContent, DialogTitle } from '@librechat/client';
import { FileText } from 'lucide-react';
import type { WhatsAppMedia } from 'librechat-data-provider';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import useLocalize from '~/hooks/useLocalize';

interface MediaProps {
  userId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  document?: WhatsAppMedia;
  mediaType?: string;
  compact?: boolean;
  expanded?: boolean;
  onOpen?: () => void;
}

export default function Media(props: MediaProps) {
  const localize = useLocalize();
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const previewRequested =
    !props.document && ['image', 'video', 'gif', 'sticker'].includes(props.mediaType ?? '');
  const unsupported = previewRequested && typeof IntersectionObserver === 'undefined';
  const automatic = previewRequested && !unsupported;
  useEffect(() => {
    if (!automatic || !host.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some((entry) => entry.isIntersecting));
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [automatic]);
  if (!props.document)
    return (
      <div ref={host} className="min-h-5 min-w-0">
        {unsupported && (
          <p role="alert" className="text-xs text-text-secondary">
            {localize('com_ui_whatsapp_media_preview_unsupported')}
          </p>
        )}
        <Attachment
          key={JSON.stringify([props.userId, props.accountId, props.chatId, props.messageId])}
          {...props}
          automatic={automatic}
          visible={visible}
        />
      </div>
    );
  return (
    <div className="min-w-0 space-y-2 rounded-theme-control border border-border-light p-2">
      <div className="flex min-w-0 items-start gap-2">
        <FileText aria-hidden="true" className="size-5 shrink-0 text-text-secondary" />
        <div className="min-w-0">
          <p className="break-all text-sm font-medium text-text-primary">
            {props.document.filename ?? localize('com_ui_whatsapp_media_document')}
          </p>
          {props.document.mimeType && (
            <p className="break-all text-xs text-text-secondary">{props.document.mimeType}</p>
          )}
        </div>
      </div>
      <Attachment {...props} />
    </div>
  );
}

function Attachment({
  userId,
  accountId,
  chatId,
  messageId,
  document,
  automatic = false,
  visible = false,
  compact = false,
  expanded = false,
  onOpen,
}: MediaProps & { automatic?: boolean; visible?: boolean }) {
  const localize = useLocalize();
  const media = useWhatsAppMedia(userId, accountId, chatId, messageId, {
    enabled: !automatic || visible,
    automatic,
  });
  const [resource, setResource] = useState<{ blob: Blob; url: string }>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const requestedDownload = useRef<string>();
  const owner = JSON.stringify([userId, accountId, chatId, messageId]);
  useEffect(() => {
    if (!media.data) return;
    const url = URL.createObjectURL(media.data);
    setResource({ blob: media.data, url });
    setPlaybackFailed(false);
    return () => URL.revokeObjectURL(url);
  }, [media.data]);
  const ready = media.active && resource?.blob === media.data ? resource : undefined;
  useEffect(() => {
    if (
      !media.active ||
      media.download.error ||
      (media.download.isSuccess && !media.loading && media.error) ||
      requestedDownload.current !== owner
    ) {
      requestedDownload.current = undefined;
      return;
    }
    if (!document || !ready || !media.download.isSuccess) return;
    // Save only after this user's explicit click and the scoped, verified GET.
    // Cached document reads and background refresh never initiate a download.
    requestedDownload.current = undefined;
    const link = window.document.createElement('a');
    link.href = ready.url;
    link.download = document.filename ?? '';
    window.document.body.appendChild(link);
    link.click();
    link.remove();
  }, [
    owner,
    document,
    ready,
    media.active,
    media.loading,
    media.error,
    media.download.error,
    media.download.isSuccess,
  ]);
  const missing = media.error?.message === 'WHATSAPP_MEDIA_NOT_DOWNLOADED';
  const error = media.download.error ?? media.error;
  const pending =
    media.loading ||
    media.download.isLoading ||
    (!!media.data && !ready) ||
    (automatic &&
      !ready &&
      (!visible || (missing && !media.download.isError && !media.download.isSuccess)));
  let feedback = localize('com_ui_whatsapp_media_unavailable');
  if (pending) feedback = localize('com_ui_loading');
  else if (error?.message === 'WHATSAPP_MEDIA_RECEIVER_RUNNING')
    feedback = localize('com_ui_whatsapp_media_receiver_busy');
  else if (playbackFailed) feedback = localize('com_ui_whatsapp_media_playback_failed');
  if (!ready || playbackFailed) {
    return (
      <div className="space-y-1 text-xs text-text-secondary">
        {(!missing || pending || media.download.error || playbackFailed) && (
          <p role={error || playbackFailed ? 'alert' : 'status'}>{feedback}</p>
        )}
        {!pending && media.active && (
          <Button
            variant="outline"
            size="sm"
            onClick={
              missing
                ? () => {
                    if (document) requestedDownload.current = owner;
                    media.download.mutate();
                  }
                : media.retry
            }
          >
            {localize(missing ? 'com_ui_whatsapp_media_download' : 'com_ui_whatsapp_retry')}
          </Button>
        )}
        {error && (!missing || media.download.error) && (
          <details>
            <summary className="cursor-pointer">
              {localize('com_ui_whatsapp_error_details')}
            </summary>
            <p className="break-words">{error.message}</p>
          </details>
        )}
      </div>
    );
  }
  if (!document && ready.blob.type.startsWith('image/')) {
    if (expanded)
      return (
        <img
          src={ready.url}
          alt={localize('com_ui_whatsapp_media_image')}
          className="max-h-[75vh] max-w-full object-contain"
          onError={() => setPlaybackFailed(true)}
        />
      );
    return (
      <>
        <Button
          variant="ghost"
          className={`block h-auto max-w-full p-0 ${compact ? 'w-full' : ''}`}
          aria-label={localize('com_ui_whatsapp_media_open_image')}
          onClick={onOpen ?? (() => setImageOpen(true))}
        >
          <img
            src={ready.url}
            alt={localize('com_ui_whatsapp_media_image')}
            loading="lazy"
            className={
              compact
                ? 'aspect-square w-full rounded-theme-control object-cover'
                : 'max-h-52 w-64 max-w-full rounded-theme-control object-contain'
            }
            onError={() => setPlaybackFailed(true)}
          />
        </Button>
        {imageOpen && (
          <Dialog open={imageOpen} onOpenChange={setImageOpen}>
            <DialogContent className="max-w-4xl p-4" aria-describedby={undefined}>
              <DialogTitle className="sr-only">
                {localize('com_ui_whatsapp_media_image')}
              </DialogTitle>
              <img
                src={ready.url}
                alt={localize('com_ui_whatsapp_media_image')}
                className="mx-auto max-h-[75vh] max-w-full object-contain"
                onError={() => setPlaybackFailed(true)}
              />
            </DialogContent>
          </Dialog>
        )}
      </>
    );
  }
  if (!document && ready.blob.type.startsWith('audio/')) {
    return (
      // Original voice messages have no verified transcript/caption track; do not fabricate one.
      // eslint-disable-next-line jsx-a11y/media-has-caption
      <audio
        src={ready.url}
        controls
        preload="none"
        aria-label={localize('com_ui_whatsapp_media_audio')}
        className="max-w-full"
        onError={() => setPlaybackFailed(true)}
      />
    );
  }
  if (document) {
    return (
      <div className="flex flex-wrap gap-2">
        {ready.blob.type === 'application/pdf' && (
          <Button variant="outline" size="sm" asChild>
            <a href={ready.url} target="_blank" rel="noopener noreferrer">
              {localize('com_ui_whatsapp_media_open_pdf')}
            </a>
          </Button>
        )}
        <Button variant="outline" size="sm" asChild>
          <a href={ready.url} download={document.filename ?? ''}>
            {localize('com_ui_whatsapp_media_download')}
          </a>
        </Button>
      </div>
    );
  }
  return (
    // Original videos have no verified caption track; retain controls without inventing captions.
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      src={ready.url}
      controls
      preload="metadata"
      aria-label={localize('com_ui_whatsapp_media_video')}
      className="max-h-52 w-64 max-w-full rounded-theme-control object-contain"
      onError={() => setPlaybackFailed(true)}
    />
  );
}
