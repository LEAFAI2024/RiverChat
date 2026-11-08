import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQuery } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, QueryKeys } from 'librechat-data-provider';
import {
  Alert,
  Button,
  OGDialog,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
} from '@librechat/client';
import { useLocalize } from '~/hooks';

const previewTypes = new Set([
  'application/pdf',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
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
  provider = 'nextcloud',
}: {
  selection: FileSelection;
  provider?: 'nextcloud' | 'filex';
  onClose: () => void;
}) {
  const localize = useLocalize();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const content = useQuery(
    provider === 'filex'
      ? [
          QueryKeys.filexFiles,
          'content',
          selection.userId,
          selection.projectId,
          selection.resourceId,
          selection.path,
        ]
      : DynamicQueryKeys.nextcloudFileContent(
          selection.userId,
          selection.projectId,
          selection.resourceId,
          selection.path,
        ),
    async ({ signal }) => {
      const response = await (
        provider === 'filex' ? dataService.getFilexFileContent : dataService.getNextcloudFileContent
      )(selection.projectId, selection.path, selection.resourceId, signal);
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
    | 'com_ui_nextcloud_file_content_failed'
    | 'com_ui_nextcloud_file_too_large'
    | 'com_ui_nextcloud_file_resource_changed' = 'com_ui_nextcloud_file_content_failed';
  if (tooLarge) errorKey = 'com_ui_nextcloud_file_too_large';
  if (resourceChanged) errorKey = 'com_ui_nextcloud_file_resource_changed';

  return (
    <OGDialog open onOpenChange={(open) => !open && onClose()}>
      <OGDialogContent
        className="flex h-[90vh] w-11/12 max-w-6xl flex-col overflow-hidden p-4"
        showCloseButton={false}
        aria-describedby={undefined}
      >
        <OGDialogHeader className="flex-row items-center justify-between gap-3">
          <OGDialogTitle className="min-w-0 truncate">{selection.name}</OGDialogTitle>
          <div className="flex shrink-0 gap-2">
            {objectUrl && !content.isError && (
              <Button asChild variant="outline" size="sm">
                <a href={objectUrl} download={selection.name}>
                  {localize('com_ui_download')}
                </a>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={onClose}>
              {localize('com_ui_close')}
            </Button>
          </div>
        </OGDialogHeader>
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
        {/* Native PDF viewers cannot render inside the sandbox used for other file types. */}
        {!content.isError &&
          objectUrl &&
          !content.isLoading &&
          contentType === 'application/pdf' && (
            <object
              className="min-h-0 w-full flex-1"
              data={objectUrl}
              type="application/pdf"
              title={selection.name}
              aria-label={selection.name}
            >
              <p role="status">{localize('com_ui_nextcloud_file_preview_unavailable')}</p>
            </object>
          )}
        {!content.isError &&
          objectUrl &&
          !content.isLoading &&
          canPreview &&
          contentType !== 'application/pdf' && (
            <iframe
              className="min-h-0 w-full flex-1"
              src={objectUrl}
              title={selection.name}
              sandbox="allow-scripts"
            />
          )}
        {!content.isError && objectUrl && !content.isLoading && !canPreview && (
          <p role="status" className="text-text-secondary py-6">
            {localize('com_ui_nextcloud_file_preview_unavailable')}
          </p>
        )}
      </OGDialogContent>
    </OGDialog>
  );
}
