import { useEffect, useRef, useState } from 'react';
import { FileText, Play } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogTitle } from '@librechat/client';
import type { WhatsAppMedia } from 'librechat-data-provider';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import useLocalize from '~/hooks/useLocalize';
import Transcribe from './Transcribe';

interface MediaProps {
  userId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  document?: WhatsAppMedia;
  mediaType?: string;
  compact?: boolean;
  expanded?: boolean;
  transcriptionEnabled?: boolean;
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
          <p role="alert" className="text-text-secondary text-xs">
            {localize('com_ui_whatsapp_media_preview_unsupported')}
          </p>
        )}
        {props.mediaType === 'audio' ? (
          <Audio
            key={JSON.stringify([props.userId, props.accountId, props.chatId, props.messageId])}
            {...props}
          />
        ) : (
          <Attachment
            key={JSON.stringify([props.userId, props.accountId, props.chatId, props.messageId])}
            {...props}
            automatic={automatic}
            visible={visible}
          />
        )}
      </div>
    );
  return (
    <div className="border-border-light rounded-theme-control min-w-0 space-y-2 border p-2">
      <div className="flex min-w-0 items-start gap-2">
        <FileText aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
        <div className="min-w-0">
          <p className="text-text-primary text-sm font-medium break-all">
            {props.document.filename ?? localize('com_ui_whatsapp_media_document')}
          </p>
          {props.document.mimeType && (
            <p className="text-text-secondary text-xs break-all">{props.document.mimeType}</p>
          )}
        </div>
      </div>
      <Attachment {...props} />
    </div>
  );
}

function Audio({ userId, accountId, chatId, messageId, transcriptionEnabled = false }: MediaProps) {
  const localize = useLocalize();
  const media = useWhatsAppMedia(userId, accountId, chatId, messageId, { lazy: true });
  const audio = useRef<HTMLAudioElement>(null);
  const requestedPlayback = useRef<string>();
  const [resource, setResource] = useState<{ blob: Blob; url: string; owner: string }>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const { data, owner, active, isCurrent } = media;
  useEffect(() => {
    requestedPlayback.current = undefined;
    setPlaybackFailed(false);
  }, [owner]);
  useEffect(() => {
    if (!active || !data?.type.startsWith('audio/')) return;
    const url = URL.createObjectURL(data);
    setResource({ blob: data, url, owner });
    return () => URL.revokeObjectURL(url);
  }, [data, owner, active]);
  const ready =
    active && resource?.owner === owner && resource.blob === data ? resource : undefined;
  useEffect(() => {
    if (!ready || !audio.current) return;
    const player = audio.current;
    return () => {
      player.pause();
      player.removeAttribute('src');
      player.load();
    };
  }, [ready]);
  const currentPlayback = useRef(isCurrent);
  currentPlayback.current = isCurrent;
  useEffect(() => {
    if (
      !active ||
      media.download.isError ||
      (media.download.isSuccess && !media.loading && data && !data.type.startsWith('audio/'))
    )
      requestedPlayback.current = undefined;
    if (!ready || !media.download.isSuccess || requestedPlayback.current !== owner) return;
    requestedPlayback.current = undefined;
    const player = audio.current;
    if (!player || !currentPlayback.current()) return;
    const checkCurrent = currentPlayback.current;
    const current = () =>
      checkCurrent() && audio.current === player && player.getAttribute('src') === ready.url;
    const play = async () => {
      try {
        await player.play();
        if (!current()) player.pause();
      } catch {
        if (current()) setPlaybackFailed(true);
        else player.pause();
      }
    };
    void play();
  }, [active, data, owner, ready, media.loading, media.download.isError, media.download.isSuccess]);
  const error = media.download.error ?? media.error;
  const invalid = !!data && !data.type.startsWith('audio/');
  const pending = media.loading || media.download.isLoading || (!!data && !invalid && !ready);
  const failed = !!error || invalid || playbackFailed;
  let feedback = localize('com_ui_whatsapp_media_unavailable');
  if (pending) feedback = localize('com_ui_loading');
  else if (playbackFailed) feedback = localize('com_ui_whatsapp_media_playback_failed');
  else if (error?.message === 'WHATSAPP_MEDIA_RECEIVER_RUNNING')
    feedback = localize('com_ui_whatsapp_media_receiver_busy');
  return (
    <div className="text-text-secondary min-w-0 space-y-1 text-xs">
      {(pending || failed) && <p role={pending ? 'status' : 'alert'}>{feedback}</p>}
      <div className="flex min-w-0 flex-wrap items-start gap-1">
        {ready ? (
          // Original voice messages have no verified caption track.
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <audio
            ref={audio}
            src={ready.url}
            controls
            preload="none"
            aria-label={localize('com_ui_whatsapp_media_audio')}
            className="h-8 w-64 max-w-full shrink-0"
            onPlaying={(event) => {
              if (
                media.isCurrent() &&
                ready.owner === media.owner &&
                audio.current === event.currentTarget &&
                event.currentTarget.getAttribute('src') === ready.url
              )
                setPlaybackFailed(false);
            }}
            onError={() => setPlaybackFailed(true)}
          />
        ) : (
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            disabled={!active || pending}
            aria-busy={pending}
            aria-label={localize(failed ? 'com_ui_whatsapp_retry' : 'com_ui_whatsapp_media_play')}
            title={localize(failed ? 'com_ui_whatsapp_retry' : 'com_ui_whatsapp_media_play')}
            onClick={() => {
              if (!media.isCurrent() || requestedPlayback.current === owner) return;
              requestedPlayback.current = owner;
              setPlaybackFailed(false);
              media.download.mutate();
            }}
          >
            <Play aria-hidden="true" className="size-4" />
          </Button>
        )}
        {transcriptionEnabled && (
          <div className="max-w-full min-w-0 flex-1 basis-24">
            <Transcribe key={media.owner} media={media} accountId={accountId} />
          </div>
        )}
      </div>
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
  const [pdfOpen, setPdfOpen] = useState(false);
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
      <div className="text-text-secondary space-y-1 text-xs">
        {(!missing || pending || media.download.error || playbackFailed) && (
          <p role={error || playbackFailed ? 'alert' : 'status'}>{feedback}</p>
        )}
        {!pending && media.active && (
          <div className="flex flex-wrap gap-2">
            {missing && document?.mimeType === 'application/pdf' && (
              <Button variant="outline" size="sm" onClick={() => media.download.mutate()}>
                {localize('com_ui_whatsapp_media_preview')}
              </Button>
            )}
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
          </div>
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
          size="bare"
          className={`block max-w-full ${compact ? 'w-full' : ''}`}
          aria-label={localize('com_ui_whatsapp_media_open_image')}
          onClick={onOpen ?? (() => setImageOpen(true))}
        >
          <img
            src={ready.url}
            alt={localize('com_ui_whatsapp_media_image')}
            loading="lazy"
            className={
              compact
                ? 'rounded-theme-control aspect-square w-full object-cover'
                : 'rounded-theme-control max-h-52 w-64 max-w-full object-contain'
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
        className="h-8 w-64 max-w-full"
        onError={() => setPlaybackFailed(true)}
      />
    );
  }
  if (document) {
    const isPdf = ready.blob.type === 'application/pdf';
    return (
      <div className="min-w-0 space-y-2">
        {isPdf && (
          <>
            <iframe
              src={ready.url}
              title={localize('com_ui_whatsapp_media_pdf_preview')}
              aria-hidden="true"
              tabIndex={-1}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="rounded-theme-control border-border-light h-32 w-64 max-w-full border"
            />
            <Dialog open={pdfOpen} onOpenChange={setPdfOpen}>
              <DialogContent className="max-w-5xl p-4" aria-describedby={undefined}>
                <DialogTitle>
                  {document.filename ?? localize('com_ui_whatsapp_media_pdf_preview')}
                </DialogTitle>
                <iframe
                  src={ready.url}
                  title={localize('com_ui_whatsapp_media_pdf_preview')}
                  referrerPolicy="no-referrer"
                  className="rounded-theme-control border-border-light h-[75vh] w-full border"
                />
              </DialogContent>
            </Dialog>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          {isPdf && (
            <Button variant="outline" size="sm" onClick={() => setPdfOpen(true)}>
              {localize('com_ui_whatsapp_media_open_pdf')}
            </Button>
          )}
          <Button variant="outline" size="sm" asChild>
            <a href={ready.url} download={document.filename ?? ''}>
              {localize('com_ui_whatsapp_media_download')}
            </a>
          </Button>
        </div>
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
      className="rounded-theme-control max-h-52 w-64 max-w-full object-contain"
      onError={() => setPlaybackFailed(true)}
    />
  );
}
