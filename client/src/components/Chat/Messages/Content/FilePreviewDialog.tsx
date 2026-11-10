import { useState, useEffect, useCallback, useMemo } from 'react';
import copy from 'copy-to-clipboard';
import { Download, FileEdit } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
} from '@librechat/client';
import type { TFile } from 'librechat-data-provider';
import {
  getFileExtension,
  getPreviewKind,
  isExtractedTextPreviewLoading,
  shouldUseExtractedTextPreview,
  shouldUseSharedFileDownload,
} from './preview';
import {
  useFilePreview,
  useFilePreviewBlob,
  useFileDownload,
  useSharedFileDownload,
  useOnlyOfficeEditedCopies,
} from '~/data-provider';
import { getDownloadFilename, logger, sortPagesByRelevance, triggerDownload } from '~/utils';
import { useMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import CopyButton from '~/components/Messages/Content/CopyButton';
import OnlyOfficeEditor from './OnlyOfficeEditor';
import { useShareContext } from '~/Providers';
import { useLocalize } from '~/hooks';

interface FilePreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  fileId?: string;
  conversationId?: string;
  filePath?: string;
  relevance?: number;
  pages?: number[];
  pageRelevance?: Record<number, number>;
  fileType?: string;
  fileSource?: string;
  fileSize?: number;
  deliveryPath?: TFile['llmDeliveryPath'];
  /** Where focus returns on close when the dialog is opened without a trigger. */
  triggerRef?: React.RefObject<HTMLElement | null>;
}

/** Formats bytes with unit suffix (differs from ~/utils/formatBytes which returns a raw number). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) {
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

/** A file's kind for display: acronyms and extensions as they are, words
 *  through the locale. */
export function getDisplayType(
  localize: ReturnType<typeof useLocalize>,
  fileType?: string,
  fileName?: string,
): string {
  if (fileType) {
    if (fileType.includes('pdf')) {
      return 'PDF';
    }
    if (fileType.includes('word') || fileType.includes('document')) {
      return localize('com_ui_file_type_document');
    }
    if (fileType.includes('spreadsheet') || fileType.includes('excel')) {
      return localize('com_ui_file_type_spreadsheet');
    }
    if (fileType.includes('presentation') || fileType.includes('powerpoint')) {
      return localize('com_ui_file_type_presentation');
    }
    if (fileType.includes('image')) {
      return localize('com_ui_file_type_image');
    }
    if (fileType.startsWith('text/')) {
      return fileType.split('/')[1]?.toUpperCase() || localize('com_ui_file_type_text');
    }
    if (fileType.includes('json')) {
      return 'JSON';
    }
    if (fileType.includes('xml')) {
      return 'XML';
    }
  }
  const ext = fileName ? getFileExtension(fileName) : '';
  return ext ? ext.toUpperCase() : localize('com_ui_file');
}

export default function FilePreviewDialog({
  open,
  onOpenChange,
  fileName,
  fileId,
  conversationId,
  relevance,
  pages,
  pageRelevance,
  fileType,
  fileSource,
  fileSize,
  deliveryPath,
  triggerRef,
}: FilePreviewDialogProps) {
  const localize = useLocalize();
  const { useUser, useFileMap } = useMessagePartsHost();
  const user = useUser();
  const { shareId } = useShareContext();
  const fileMap = useFileMap();
  const showExtractedText = shouldUseExtractedTextPreview(
    deliveryPath ?? (!shareId && fileId ? fileMap?.[fileId]?.llmDeliveryPath : undefined),
  );
  const {
    data: extractedPreview,
    isInitialLoading: extractedTextLoading,
    isFetching: extractedTextFetching,
    isError: extractedTextError,
    refetch: refetchExtractedPreview,
  } = useFilePreview(
    fileId,
    {
      enabled: open && showExtractedText && !!fileId,
    },
    shareId,
  );
  // Downloads own URLs; previews share bytes and create only their display URL.
  const { refetch: downloadOwned } = useFileDownload(user?.id ?? '', fileId, { direct: false });
  const { refetch: downloadShared } = useSharedFileDownload(shareId, fileId);
  const { refetch: previewFile } = useFilePreviewBlob(user?.id, fileId, shareId);
  // A shared viewer must stay inside the share-scoped authorization boundary;
  // citation and retrieval previews do not carry a rewritten filepath signal.
  const useShared = shouldUseSharedFileDownload(shareId, fileId);
  const downloadFile = useShared ? downloadShared : downloadOwned;

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileBlobUrl, setFileBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [officeOpen, setOfficeOpen] = useState(false);

  const previewKind = showExtractedText ? false : getPreviewKind(fileName, fileType, fileSource);
  const officeExtension = getFileExtension(fileName).toLowerCase();
  const canOpenInOffice =
    !shareId && !!fileId && !!conversationId && ['docx', 'xlsx', 'pptx'].includes(officeExtension);
  const editedCopies = useOnlyOfficeEditedCopies(fileId, conversationId, user?.id, {
    enabled: open && canOpenInOffice,
    refetchInterval: officeOpen ? 1_500 : false,
  });
  const downloadFilename = getDownloadFilename(fileName, fileId, fileSource);
  const displayedText = showExtractedText ? (extractedPreview?.text ?? null) : fileContent;
  const isLoading =
    (!showExtractedText && loading) ||
    (showExtractedText &&
      isExtractedTextPreviewLoading(
        extractedPreview?.status,
        extractedTextLoading,
        extractedTextError,
      ));
  const hasPreviewError =
    (!showExtractedText && previewError) ||
    (showExtractedText &&
      (extractedTextError ||
        extractedPreview?.status === 'failed' ||
        (extractedPreview?.status === 'ready' && extractedPreview.text == null)));

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    setFileContent(null);
    setFileBlobUrl(null);
    setPreviewError(false);
    setLoading(false);
    if (!open || !fileId || !previewKind) {
      return;
    }

    setLoading(true);
    const load = async () => {
      try {
        const { data: blob } = await previewFile();
        if (!blob) {
          throw new Error('Preview download unavailable');
        }
        if (cancelled) {
          return;
        }
        if (previewKind === 'text') {
          const text = await blob.text();
          if (!cancelled) {
            setFileContent(text);
          }
        } else {
          objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
          setFileBlobUrl(objectUrl);
        }
      } catch {
        if (!cancelled) {
          setPreviewError(true);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [open, fileId, previewKind, previewFile, shareId, user?.id]);

  const handleDownload = useCallback(async () => {
    if (!fileId) {
      return;
    }
    try {
      const result = await downloadFile();
      if (!result.data) {
        return;
      }
      triggerDownload(result.data, downloadFilename);
    } catch (err) {
      logger.error('[FilePreviewDialog] Download failed:', err);
    }
  }, [downloadFile, downloadFilename, fileId]);

  useEffect(() => {
    if (!open) {
      setIsCopied(false);
      setOfficeOpen(false);
    }
  }, [open]);

  const handleCopy = useCallback(() => {
    if (!displayedText) {
      return;
    }
    copy(displayedText, { format: 'text/plain' });
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 3000);
  }, [displayedText]);

  const displayType = useMemo(
    () => getDisplayType(localize, fileType, fileName),
    [localize, fileType, fileName],
  );
  const sortedPages = useMemo(
    () => (pages && pageRelevance ? sortPagesByRelevance(pages, pageRelevance) : pages),
    [pages, pageRelevance],
  );

  const metaParts: string[] = [displayType];
  if (relevance != null && relevance > 0) {
    metaParts.push(`${localize('com_ui_relevance')}: ${Math.round(relevance * 100)}%`);
  }
  if (fileSize != null && fileSize > 0) {
    metaParts.push(formatBytes(fileSize));
  }
  if (sortedPages && sortedPages.length > 0) {
    metaParts.push(localize('com_file_pages', { pages: sortedPages.join(', ') }));
  }

  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent
        className={`flex w-full flex-col !overflow-hidden p-0 ${officeOpen ? 'h-[min(90vh,900px)] max-w-7xl' : 'max-w-4xl'}`}
        showCloseButton={true}
      >
        <div className="shrink-0 px-6 pt-6 pr-12">
          <OGDialogTitle className="truncate text-base">{fileName}</OGDialogTitle>
          <div className="mt-0.5 flex items-center gap-3">
            <OGDialogDescription className="min-w-0 truncate">
              {metaParts.join(' · ')}
            </OGDialogDescription>
            {fileId && (
              <button
                type="button"
                onClick={handleDownload}
                className="text-text-secondary hover:text-text-primary focus-visible:ring-focus-subtle inline-flex shrink-0 items-center gap-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
                aria-label={`${localize('com_ui_download')} ${fileName}`}
              >
                <Download className="size-3" aria-hidden="true" />
                {localize('com_ui_download')}
              </button>
            )}
            {canOpenInOffice && !officeOpen && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => setOfficeOpen(true)}
              >
                <FileEdit className="mr-2 size-4" aria-hidden="true" />
                {localize('com_ui_onlyoffice_open')}
              </Button>
            )}
            {officeOpen && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => setOfficeOpen(false)}
              >
                {localize('com_ui_onlyoffice_close')}
              </Button>
            )}
          </div>
        </div>

        <div
          className={`relative min-h-0 flex-1 px-6 pt-4 pb-6 ${officeOpen ? 'flex overflow-hidden' : 'overflow-y-auto'}`}
        >
          {officeOpen && fileId && conversationId ? (
            <OnlyOfficeEditor
              key={fileId}
              fileId={fileId}
              conversationId={conversationId}
              fileName={fileName}
            />
          ) : null}
          {!officeOpen && (
            <>
              {canOpenInOffice && editedCopies.isLoading ? (
                <p className="text-text-secondary mb-4 text-sm" role="status">
                  {localize('com_ui_onlyoffice_copies_loading')}
                </p>
              ) : null}
              {canOpenInOffice && editedCopies.isError ? (
                <div
                  className="text-text-secondary mb-4 flex items-center gap-2 text-sm"
                  role="status"
                >
                  <span>{localize('com_ui_onlyoffice_copies_unavailable')}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void editedCopies.refetch()}
                  >
                    {localize('com_ui_retry')}
                  </Button>
                </div>
              ) : null}
              {canOpenInOffice && editedCopies.data?.files.length ? (
                <section
                  className="border-border-light mb-4 rounded-lg border p-3"
                  aria-label={localize('com_ui_onlyoffice_edited_copies')}
                >
                  <h3 className="text-text-primary mb-2 text-sm font-medium">
                    {localize('com_ui_onlyoffice_edited_copies')}
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {editedCopies.data.files.map((file) => (
                      <EditedCopyRow key={file.fileId} userId={user?.id ?? ''} file={file} />
                    ))}
                  </ul>
                </section>
              ) : null}
              {isLoading && (
                <div className="bg-surface-secondary flex h-60 items-center justify-center rounded-lg">
                  <span className="shimmer text-text-secondary text-sm">
                    {localize('com_ui_loading')}
                  </span>
                </div>
              )}
              {hasPreviewError && !isLoading && (
                <div className="bg-surface-secondary flex h-32 flex-col items-center justify-center gap-2 rounded-lg">
                  <span className="text-text-secondary text-sm">
                    {localize('com_ui_preview_unavailable')}
                  </span>
                  {showExtractedText && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={extractedTextFetching}
                      onClick={() => void refetchExtractedPreview()}
                    >
                      {localize('com_ui_retry')}
                    </Button>
                  )}
                </div>
              )}
              {fileBlobUrl && !showExtractedText && (
                <iframe
                  src={fileBlobUrl}
                  title={`${localize('com_ui_preview')}: ${fileName}`}
                  className="border-border-light h-[70vh] w-full rounded-lg border"
                />
              )}
              {displayedText !== null && !isLoading && !hasPreviewError && (
                <>
                  <div className="pointer-events-none sticky top-0 z-10 flex justify-end pr-1">
                    <CopyButton
                      isCopied={isCopied}
                      onClick={handleCopy}
                      iconOnly
                      label={localize('com_ui_copy')}
                      className="bg-surface-secondary pointer-events-auto rounded-lg"
                    />
                  </div>
                  <div className="bg-surface-secondary -mt-8 rounded-lg p-4">
                    <pre className="text-text-primary pr-8 font-mono text-sm leading-6 break-words whitespace-pre-wrap">
                      {displayedText}
                    </pre>
                  </div>
                </>
              )}
              {!previewKind && !showExtractedText && !isLoading && (
                <div className="bg-surface-secondary flex h-32 items-center justify-center rounded-lg">
                  <span className="text-text-secondary text-sm">
                    {localize('com_ui_preview_unavailable')}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}

function EditedCopyRow({
  userId,
  file,
}: {
  userId: string;
  file: { fileId: string; filename: string };
}) {
  const localize = useLocalize();
  const { refetch, isFetching } = useFileDownload(userId, file.fileId, { direct: false });

  const handleDownload = useCallback(async () => {
    const result = await refetch();
    if (result.data) {
      triggerDownload(result.data, file.filename);
    }
  }, [file.filename, refetch]);

  return (
    <li className="flex min-w-0 items-center justify-between gap-3">
      <span className="text-text-secondary min-w-0 truncate text-sm">{file.filename}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={isFetching || !userId}
        onClick={() => void handleDownload()}
      >
        <Download className="mr-2 size-4" aria-hidden="true" />
        {localize('com_ui_onlyoffice_download_copy')}
      </Button>
    </li>
  );
}
