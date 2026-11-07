import { useEffect, useRef, useState } from 'react';
import { Download, Expand, FileText, Play, RotateCw } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogTitle } from '@librechat/client';
import type { WhatsAppMedia } from 'librechat-data-provider';
import { useWhatsAppOwnerScope } from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import useLocalize from '~/hooks/useLocalize';
import Transcribe from './Transcribe';
import Format from './Format';

interface MediaProps {
  userId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  document?: WhatsAppMedia;
  filename?: string;
  mediaType?: string;
  compact?: boolean;
  expanded?: boolean;
  transcriptionEnabled?: boolean;
  onOpen?: () => void;
}

// Keep Markdown parsing and DOM work bounded; larger files remain downloadable.
const MAX_FULL_TEXT_PREVIEW_BYTES = 1024 * 1024;

export default function Media(props: MediaProps) {
  const scope = useWhatsAppOwnerScope(props.userId, props.accountId);
  if (!scope.active) return null;
  const key = JSON.stringify([
    props.userId,
    scope.session.generation,
    props.accountId,
    props.chatId,
    props.messageId,
    props.document?.filename,
    props.document?.mimeType,
  ]);
  return <ScopedMedia key={key} {...props} />;
}

function ScopedMedia(props: MediaProps) {
  const localize = useLocalize();
  const mediaKey = JSON.stringify([props.userId, props.accountId, props.chatId, props.messageId]);
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [openedDocument, setOpenedDocument] = useState<string>();
  const documentMime = props.document?.mimeType?.split(';')[0].trim().toLowerCase();
  const documentFilename = props.document?.filename?.toLowerCase() ?? '';
  const privateKey = /\.(pem|ppk)$/i.test(documentFilename);
  const documentKey = JSON.stringify([mediaKey, documentFilename, documentMime]);
  const documentImagePreviewRequested =
    !privateKey &&
    (documentMime?.startsWith('image/') === true ||
      /\.(avif|bmp|gif|jpe?g|png|webp)$/.test(documentFilename));
  const pdfPreviewRequested =
    !privateKey && (documentMime === 'application/pdf' || documentFilename.endsWith('.pdf'));
  const textDocument =
    !!props.document &&
    (privateKey ||
      (!documentImagePreviewRequested &&
        !pdfPreviewRequested &&
        isTextAttachment(documentMime, documentFilename)));
  const previewRequested =
    documentImagePreviewRequested ||
    pdfPreviewRequested ||
    (!props.document && ['image', 'video', 'gif', 'sticker'].includes(props.mediaType ?? ''));
  const unsupported = previewRequested && typeof IntersectionObserver === 'undefined';
  const automatic = previewRequested && !unsupported;
  useEffect(() => {
    const target = host.current;
    if (!automatic || !target || typeof IntersectionObserver === 'undefined') return;
    if (intersectsViewport(target)) setVisible(true);
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some((entry) => entry.isIntersecting) || intersectsViewport(target));
    });
    observer.observe(target);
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
          <Audio key={mediaKey} {...props} />
        ) : (
          <Attachment key={mediaKey} {...props} automatic={automatic} visible={visible} />
        )}
      </div>
    );
  return (
    <div
      ref={host}
      className="border-border-light rounded-theme-control min-w-0 space-y-2 border p-2"
    >
      <div className="flex min-w-0 items-start gap-2">
        <FileText aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
        <div className="min-w-0">
          {textDocument && openedDocument !== documentKey ? (
            <Button
              variant="ghost"
              size="bare"
              className="text-left"
              onClick={() => setOpenedDocument(documentKey)}
            >
              {props.document.filename ?? localize('com_ui_whatsapp_media_document')}
            </Button>
          ) : (
            <p className="text-text-primary text-sm font-medium break-all">
              {props.document.filename ?? localize('com_ui_whatsapp_media_document')}
            </p>
          )}
          {props.document.mimeType && (
            <p className="text-text-secondary text-xs break-all">{props.document.mimeType}</p>
          )}
        </div>
      </div>
      {(!textDocument || openedDocument === documentKey) && (
        <Attachment
          key={mediaKey}
          {...props}
          automatic={textDocument || automatic}
          visible={textDocument || visible}
        />
      )}
    </div>
  );
}

function intersectsViewport(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.top < window.innerHeight &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.right > 0
  );
}

function isTextAttachment(mime: string | undefined, filename: string): boolean {
  return (
    mime === 'text/plain' ||
    mime === 'text/csv' ||
    mime === 'text/markdown' ||
    (mime === 'application/octet-stream' && filename.endsWith('.pem')) ||
    (mime === 'application/x-putty-private-key' && filename.endsWith('.ppk'))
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
  filename,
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
    filename: document?.filename ?? filename,
  });
  const [resource, setResource] = useState<{ blob: Blob; url: string }>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [textPreview, setTextPreview] = useState<{ blob: Blob; text: string; complete: boolean }>();
  const [fullText, setFullText] = useState<{ blob: Blob; text: string }>();
  const [textPreviewLimited, setTextPreviewLimited] = useState(false);
  const [textLoading, setTextLoading] = useState(false);
  const [textFailed, setTextFailed] = useState(false);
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
  const attachmentFilename = document?.filename ?? filename;
  const privateKey = /\.(pem|ppk)$/i.test(attachmentFilename ?? '');
  const textDocument =
    !!document &&
    !!ready &&
    isTextAttachment(
      ready.blob.type.split(';')[0].trim().toLowerCase(),
      attachmentFilename?.toLowerCase() ?? '',
    );
  useEffect(() => {
    setTextOpen(false);
    setTextPreview(undefined);
    setFullText(undefined);
    setTextPreviewLimited(false);
    setTextLoading(false);
    setTextFailed(false);
    if (!textDocument || !ready) return;
    let current = true;
    const readPreview = async () => {
      const byteLimit = 4096;
      const text = await ready.blob.slice(0, byteLimit).text();
      if (text.includes('\0')) throw new Error('WHATSAPP_MEDIA_TEXT_INVALID');
      if (current)
        setTextPreview({ blob: ready.blob, text, complete: ready.blob.size <= byteLimit });
    };
    void readPreview().catch(() => {
      if (current) setTextFailed(true);
    });
    return () => {
      current = false;
    };
  }, [owner, attachmentFilename, textDocument, ready]);
  const waitingForVisibility = automatic && !visible && !ready;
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
    if (!ready || !media.download.isSuccess) return;
    // Save only after this user's explicit click and the scoped, verified GET.
    // Cached document reads and background refresh never initiate a download.
    requestedDownload.current = undefined;
    const link = window.document.createElement('a');
    link.href = ready.url;
    link.download = document?.filename ?? filename ?? '';
    window.document.body.appendChild(link);
    link.click();
    link.remove();
  }, [
    owner,
    document,
    filename,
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
      visible &&
      !ready &&
      missing &&
      !media.download.isError &&
      !media.download.isSuccess);
  let feedback = localize('com_ui_whatsapp_media_unavailable');
  if (pending) feedback = localize('com_ui_loading');
  else if (error?.message === 'WHATSAPP_MEDIA_RECEIVER_RUNNING')
    feedback = localize('com_ui_whatsapp_media_receiver_busy');
  else if (playbackFailed) feedback = localize('com_ui_whatsapp_media_playback_failed');
  if (waitingForVisibility) return <div aria-hidden="true" className="min-h-5" />;
  if (!ready || playbackFailed) {
    return (
      <div className="text-text-secondary space-y-1 text-xs">
        {(!missing || pending || media.download.error || playbackFailed) && (
          <p role={error || playbackFailed ? 'alert' : 'status'}>{feedback}</p>
        )}
        {!pending && media.active && (
          <Button
            variant="quiet"
            size="icon-xs"
            className="shrink-0"
            aria-label={localize(
              missing ? 'com_ui_whatsapp_media_download' : 'com_ui_whatsapp_retry',
            )}
            title={localize(missing ? 'com_ui_whatsapp_media_download' : 'com_ui_whatsapp_retry')}
            onClick={
              missing
                ? () => {
                    requestedDownload.current = owner;
                    media.download.mutate();
                  }
                : media.retry
            }
          >
            {missing ? (
              <Download aria-hidden="true" className="size-4" />
            ) : (
              <RotateCw aria-hidden="true" className="size-4" />
            )}
          </Button>
        )}
      </div>
    );
  }
  if (ready.blob.type.startsWith('image/')) {
    if (expanded)
      return (
        <div className="min-w-0 space-y-1">
          <img
            src={ready.url}
            alt={localize('com_ui_whatsapp_media_image')}
            className="max-h-[75vh] max-w-full object-contain"
            onError={() => setPlaybackFailed(true)}
          />
          <div className="flex justify-end">
            <DownloadLink
              href={ready.url}
              filename={document?.filename ?? filename}
              label={localize('com_ui_whatsapp_media_download')}
            />
          </div>
        </div>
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
              <div className="flex justify-end">
                <DownloadLink
                  href={ready.url}
                  filename={document?.filename ?? filename}
                  label={localize('com_ui_whatsapp_media_download')}
                />
              </div>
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
    if (textDocument && ready) {
      const shownPreview = textPreview?.blob === ready.blob ? textPreview : undefined;
      const shownFullText = fullText?.blob === ready.blob ? fullText.text : undefined;
      const renderText = (text: string) =>
        privateKey ? (
          <pre className="break-all whitespace-pre-wrap">{text}</pre>
        ) : (
          <Format text={text} end={text.length} links={[]} />
        );
      const renderTextContent = () => {
        if (shownFullText !== undefined) return renderText(shownFullText);
        if (textPreviewLimited)
          return (
            <>
              {shownPreview && renderText(`${shownPreview.text}\n`)}
              <p role="status">{localize('com_ui_whatsapp_media_text_preview_limited')}</p>
            </>
          );
        if (textLoading) return <p role="status">{localize('com_ui_loading')}</p>;
        if (textFailed)
          return <p role="status">{localize('com_ui_whatsapp_media_text_unavailable')}</p>;
        return null;
      };
      const openText = () => {
        setTextOpen(true);
        setTextFailed(false);
        if (ready.blob.size > MAX_FULL_TEXT_PREVIEW_BYTES) {
          setFullText(undefined);
          setTextPreviewLimited(true);
          setTextLoading(false);
          return;
        }
        setTextPreviewLimited(false);
        setTextLoading(true);
        void ready.blob
          .text()
          .then((text) => {
            if (text.includes('\0')) throw new Error('WHATSAPP_MEDIA_TEXT_INVALID');
            if (media.isCurrent()) setFullText({ blob: ready.blob, text });
          })
          .catch(() => {
            if (media.isCurrent()) setTextFailed(true);
          })
          .finally(() => {
            if (media.isCurrent()) setTextLoading(false);
          });
      };
      return (
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 items-start gap-1">
            <Button
              variant="quiet"
              size="icon-xs"
              className="shrink-0"
              aria-label={localize('com_ui_whatsapp_media_open_text')}
              title={localize('com_ui_whatsapp_media_open_text')}
              onClick={openText}
            >
              <Expand aria-hidden="true" className="size-4" />
            </Button>
            <DownloadLink
              href={ready.url}
              filename={attachmentFilename}
              label={localize('com_ui_whatsapp_media_download')}
            />
          </div>
          {shownPreview && (
            <div className="border-border-light rounded-theme-control max-h-32 max-w-64 overflow-auto border p-2 text-left text-xs">
              {renderText(shownPreview.complete ? shownPreview.text : `${shownPreview.text}\n`)}
              {!shownPreview.complete && <span aria-hidden="true">…</span>}
            </div>
          )}
          {textFailed && (
            <p role="status" className="text-text-secondary text-xs">
              {localize('com_ui_whatsapp_media_text_unavailable')}
            </p>
          )}
          <Dialog
            open={textOpen}
            onOpenChange={(open) => {
              setTextOpen(open);
              if (!open) setFullText(undefined);
            }}
          >
            <DialogContent className="max-w-5xl p-4" aria-describedby={undefined}>
              <div className="flex min-w-0 items-start justify-between gap-2">
                <DialogTitle className="break-all">
                  {document.filename ?? localize('com_ui_whatsapp_media_text_preview')}
                </DialogTitle>
                <DownloadLink
                  href={ready.url}
                  filename={attachmentFilename}
                  label={localize('com_ui_whatsapp_media_download')}
                />
              </div>
              <div className="max-h-[75vh] overflow-auto">{renderTextContent()}</div>
            </DialogContent>
          </Dialog>
        </div>
      );
    }
    return (
      <div className="min-w-0">
        <div className="flex min-w-0 items-start gap-1">
          {isPdf && (
            <Button
              variant="ghost"
              size="bare"
              className="block h-32 w-64 max-w-full cursor-zoom-in overflow-hidden"
              aria-label={localize('com_ui_whatsapp_media_open_pdf')}
              title={localize('com_ui_whatsapp_media_open_pdf')}
              onClick={() => setPdfOpen(true)}
            >
              <iframe
                src={ready.url}
                title={localize('com_ui_whatsapp_media_pdf_preview')}
                aria-hidden="true"
                tabIndex={-1}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="rounded-theme-control border-border-light pointer-events-none h-full w-full border"
              />
            </Button>
          )}
          <DownloadLink
            href={ready.url}
            filename={document.filename}
            label={localize('com_ui_whatsapp_media_download')}
          />
        </div>
        {isPdf && (
          <>
            <Dialog open={pdfOpen} onOpenChange={setPdfOpen}>
              <DialogContent className="max-w-5xl p-4" aria-describedby={undefined}>
                <div className="flex items-start justify-between gap-2">
                  <DialogTitle>
                    {document.filename ?? localize('com_ui_whatsapp_media_pdf_preview')}
                  </DialogTitle>
                  <DownloadLink
                    href={ready.url}
                    filename={document.filename}
                    label={localize('com_ui_whatsapp_media_download')}
                  />
                </div>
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

function DownloadLink({
  href,
  filename,
  label,
}: {
  href: string;
  filename?: string;
  label: string;
}) {
  return (
    <Button variant="quiet" size="icon-xs" className="shrink-0" asChild title={label}>
      <a href={href} download={filename ?? ''} aria-label={label}>
        <Download aria-hidden="true" className="size-4" />
      </a>
    </Button>
  );
}
