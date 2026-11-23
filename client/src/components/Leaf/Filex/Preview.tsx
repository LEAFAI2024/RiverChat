import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from 'librechat-data-provider';
import {
  Alert,
  Button,
  OGDialog,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
} from '@librechat/client';
import type { RefObject } from 'react';
import { useLocalize } from '~/hooks';

const previewTypes = new Set([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
]);

export type FileSelection = {
  userId: string;
  projectId: string;
  resourceId: string;
  path: string;
  name: string;
};

export default function Preview({
  selection,
  onClose,
  onShareWithAI,
  returnFocus,
  fullPage = false,
}: {
  selection: FileSelection;
  onClose: () => void;
  onShareWithAI?: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
  fullPage?: boolean;
}) {
  const localize = useLocalize();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const content = useQuery(
    [
      QueryKeys.filexFiles,
      'content',
      selection.userId,
      selection.projectId,
      selection.resourceId,
      selection.path,
    ],
    async ({ signal }) => {
      const response = await dataService.getFilexFileContent(
        selection.projectId,
        selection.path,
        selection.resourceId,
        signal,
      );
      return response.data;
    },
    { retry: false, cacheTime: 0, refetchOnWindowFocus: false },
  );

  useEffect(() => {
    if (!content.data) return;
    const url = URL.createObjectURL(content.data);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [content.data]);

  const contentType = content.data?.type.split(';', 1)[0].toLowerCase() ?? '';
  const canPreview = previewTypes.has(contentType);
  const tooLarge = isAxiosError(content.error) && content.error.response?.status === 413;
  const resourceChanged = isAxiosError(content.error) && content.error.response?.status === 409;
  let errorKey:
    | 'com_ui_filex_file_content_failed'
    | 'com_ui_filex_file_too_large'
    | 'com_ui_filex_file_resource_changed' = 'com_ui_filex_file_content_failed';
  if (tooLarge) errorKey = 'com_ui_filex_file_too_large';
  if (resourceChanged) errorKey = 'com_ui_filex_file_resource_changed';

  const actions = (
    <div className="flex shrink-0 gap-2">
      {onShareWithAI && (
        <Button variant="outline" size="sm" onClick={onShareWithAI}>
          {localize('com_ui_filex_share_with_ai_action')}
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={onClose}>
        {localize(fullPage ? 'com_ui_filex_back_to_chat' : 'com_ui_close')}
      </Button>
    </div>
  );
  const previewContent = (
    <>
      {content.isError && (
        <div>
          <Alert variant="error">{localize(errorKey)}</Alert>
          {!resourceChanged && (
            <Button variant="outline" className="mt-3" onClick={() => void content.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          )}
        </div>
      )}
      {!content.isError && (!objectUrl || content.isLoading) && (
        <p role="status">{localize('com_ui_loading')}</p>
      )}
      {!content.isError && objectUrl && !content.isLoading && canPreview && (
        <iframe
          className="min-h-0 w-full flex-1"
          src={objectUrl}
          title={selection.name}
          sandbox="allow-scripts"
        />
      )}
      {!content.isError && objectUrl && !content.isLoading && !canPreview && (
        <p role="status" className="text-text-secondary py-6">
          {localize('com_ui_filex_file_preview_unavailable')}
        </p>
      )}
    </>
  );

  if (fullPage) {
    return (
      <main className="bg-surface-primary text-text-primary flex h-screen min-h-0 flex-col">
        <header className="border-border-light flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4">
          <h1 className="min-w-0 truncate text-sm font-semibold">{selection.name}</h1>
          {actions}
        </header>
        <section
          className="flex min-h-0 flex-1 flex-col overflow-auto p-4"
          aria-label={selection.name}
        >
          {previewContent}
        </section>
      </main>
    );
  }

  return (
    <OGDialog open onOpenChange={(open) => !open && onClose()}>
      <OGDialogContent
        className="flex h-[90vh] w-11/12 max-w-6xl flex-col overflow-hidden p-4"
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current?.isConnected) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <OGDialogHeader className="flex-row items-center justify-between gap-3">
          <OGDialogTitle className="min-w-0 truncate">{selection.name}</OGDialogTitle>
          {actions}
        </OGDialogHeader>
        {previewContent}
      </OGDialogContent>
    </OGDialog>
  );
}
