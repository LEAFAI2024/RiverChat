import { useEffect, useRef, useState } from 'react';
import { Camera, Upload as UploadIcon } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import {
  Alert,
  Button,
  OGDialog,
  OGDialogTrigger,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
} from '@librechat/client';
import type { FilexNativeSession } from 'librechat-data-provider';
import type { DragEvent } from 'react';
import type { DroppedFile } from './drop';
import { collectDroppedFiles } from './drop';
import { useLocalize } from '~/hooks';

type SelectedFile = { id: number; file: File; relativePath: string };

function pathKey(path: string): string {
  return path.toLocaleLowerCase('en');
}

function isSafeRelativePath(value: string): boolean {
  return (
    Boolean(value) &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    value.split('/').every((segment) => segment && segment !== '.' && segment !== '..')
  );
}

export default function Upload({
  userId,
  projectId,
  session,
  maxUploadBytes,
  onRefresh,
  droppedFiles,
}: {
  userId: string;
  projectId: string;
  session: FilexNativeSession;
  maxUploadBytes: number;
  onRefresh: () => void;
  droppedFiles?: { id: number; resourceId: string; files: DroppedFile[] } | null;
}) {
  const localize = useLocalize();
  const client = useQueryClient();
  const controller = useRef<AbortController>();
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const confirmedCount = useRef(0);
  const nextSelectedFileId = useRef(0);
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [confirmedFiles, setConfirmedFiles] = useState<string[]>([]);
  const [uncertainFiles, setUncertainFiles] = useState<string[]>([]);
  const [dropError, setDropError] = useState(false);
  const [readingDrop, setReadingDrop] = useState(false);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);

  const upload = useMutation({
    mutationKey: [MutationKeys.filexUpload, userId, projectId, session.resourceId],
    retry: false,
    mutationFn: async (selected: SelectedFile[]) => {
      confirmedCount.current = 0;
      for (const { file, relativePath } of selected) {
        if (!controller.current || controller.current.signal.aborted) {
          if (mounted.current) setUncertainFiles((paths) => [...new Set([...paths, relativePath])]);
          throw new Error('FILEX_UPLOAD_UNCONFIRMED');
        }
        try {
          const receipt = await dataService.uploadFilexFile(
            projectId,
            session.resourceId,
            file,
            relativePath,
            controller.current.signal,
          );
          if (
            receipt.name !== file.name ||
            receipt.path !== relativePath ||
            receipt.size !== file.size ||
            !/^[a-f0-9]{64}$/.test(receipt.sha256)
          ) {
            throw new Error('FILEX_UPLOAD_UNCONFIRMED');
          }
        } catch (error) {
          if (mounted.current) setUncertainFiles((paths) => [...new Set([...paths, relativePath])]);
          throw error;
        }
        confirmedCount.current += 1;
        if (mounted.current) setConfirmedFiles((paths) => [...new Set([...paths, relativePath])]);
      }
      return selected.map(({ relativePath }) => relativePath);
    },
    onSettled: async () => {
      if (!mounted.current || confirmedCount.current === 0) return;
      await client.invalidateQueries([QueryKeys.filexFiles, userId, projectId]);
      if (mounted.current) onRefresh();
    },
  });

  const resetSelection = () => {
    setFiles([]);
    nextSelectedFileId.current = 0;
    if (filesInput.current) filesInput.current.value = '';
    if (folderInput.current) folderInput.current.value = '';
    if (cameraInput.current) cameraInput.current.value = '';
    setConfirmedFiles([]);
    setUncertainFiles([]);
    setDropError(false);
    setReadingDrop(false);
    confirmedCount.current = 0;
    setStopped(false);
    upload.reset();
  };
  const close = () => {
    if (upload.isLoading) {
      setStopped(true);
      controller.current?.abort();
    } else {
      setOpen(false);
      resetSelection();
    }
  };
  const acceptSelection = (incoming: Array<Omit<SelectedFile, 'id'>>) => {
    const replacedPaths = new Set(incoming.map(({ relativePath }) => pathKey(relativePath)));
    const additions = incoming.map((item) => ({ ...item, id: nextSelectedFileId.current++ }));
    setFiles((current) => [...current, ...additions]);
    setConfirmedFiles((paths) => paths.filter((path) => !replacedPaths.has(pathKey(path))));
    setUncertainFiles((paths) => paths.filter((path) => !replacedPaths.has(pathKey(path))));
    setDropError(false);
    confirmedCount.current = 0;
    setStopped(false);
    upload.reset();
  };
  useEffect(() => {
    if (!droppedFiles?.files.length || droppedFiles.resourceId !== session.resourceId) return;
    acceptSelection(droppedFiles.files);
    setOpen(true);
    // A sequence id makes repeated drops of the same file list distinct requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droppedFiles?.id, droppedFiles?.resourceId, session.resourceId]);
  const duplicatePaths =
    new Set(files.map(({ relativePath }) => pathKey(relativePath))).size !== files.length;
  const tooLarge = files.some(({ file }) => file.size > maxUploadBytes);
  const pendingFiles = files.filter(
    (item) => !confirmedFiles.some((path) => pathKey(path) === pathKey(item.relativePath)),
  );
  const hasUnsafePath = files.some(({ relativePath }) => !isSafeRelativePath(relativePath));
  const handleDialogDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    if (upload.isLoading) return;
    setDropError(false);
    setReadingDrop(true);
    void collectDroppedFiles(event.dataTransfer)
      .then((selected) => {
        if (mounted.current) acceptSelection(selected);
      })
      .catch(() => {
        if (mounted.current) setDropError(true);
      })
      .finally(() => {
        if (mounted.current) setReadingDrop(false);
      });
  };

  return (
    <OGDialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <div className="border-border-light flex shrink-0 items-center justify-between gap-4 border-b px-4 py-2">
        <p className="text-text-secondary hidden text-sm md:block">
          {localize('com_ui_filex_drop_files_hint')}
        </p>
        <OGDialogTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label={localize('com_ui_filex_upload')}
            title={localize('com_ui_filex_upload')}
          >
            <UploadIcon aria-hidden="true" className="size-4" />
          </Button>
        </OGDialogTrigger>
      </div>
      <OGDialogContent
        showCloseButton={false}
        aria-describedby="filex-upload-destination"
        className="w-11/12 max-w-lg p-5"
      >
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_ui_filex_upload')}</OGDialogTitle>
        </OGDialogHeader>
        <p id="filex-upload-destination">
          {localize('com_ui_filex_upload_destination')}: {session.displayName}
        </p>
        <p>{localize('com_ui_filex_upload_limit', { bytes: maxUploadBytes.toLocaleString() })}</p>
        <p>{localize('com_ui_filex_upload_folder_note')}</p>
        <div
          className="border-border-light rounded-lg border border-dashed p-3"
          onDragOver={(event) => {
            if (!Array.from(event.dataTransfer.types).includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={handleDialogDrop}
        >
          <p>{localize('com_ui_filex_drop_files')}</p>
          {readingDrop && <p role="status">{localize('com_ui_filex_drop_reading')}</p>}
          {dropError && <Alert variant="error">{localize('com_ui_filex_drop_failed')}</Alert>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={upload.isLoading}
            onClick={() => filesInput.current?.click()}
          >
            {localize('com_ui_filex_upload_choose_files')}
          </Button>
          <Button
            variant="outline"
            disabled={upload.isLoading}
            onClick={() => folderInput.current?.click()}
          >
            {localize('com_ui_filex_upload_choose_folder')}
          </Button>
          <Button
            variant="outline"
            className="md:hidden"
            disabled={upload.isLoading}
            onClick={() => cameraInput.current?.click()}
          >
            <Camera aria-hidden="true" className="mr-2 size-4" />
            {localize('com_ui_filex_upload_take_photo')}
          </Button>
          <input
            ref={filesInput}
            className="sr-only"
            aria-label={localize('com_ui_filex_upload_choose_files')}
            type="file"
            multiple
            disabled={upload.isLoading}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []).map((file) => ({
                file,
                relativePath: file.name,
              }));
              event.target.value = '';
              acceptSelection(selected);
            }}
          />
          <input
            ref={folderInput}
            className="sr-only"
            aria-label={localize('com_ui_filex_upload_choose_folder')}
            type="file"
            multiple
            {...{ webkitdirectory: '', directory: '' }}
            disabled={upload.isLoading}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []).map((file) => ({
                file,
                relativePath:
                  (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
              }));
              event.target.value = '';
              acceptSelection(selected);
            }}
          />
          <input
            ref={cameraInput}
            className="sr-only"
            aria-label={localize('com_ui_filex_upload_take_photo')}
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            disabled={upload.isLoading}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []).map((file) => ({
                file,
                relativePath: file.name,
              }));
              event.target.value = '';
              acceptSelection(selected);
            }}
          />
        </div>
        {files.length > 0 && (
          <ul aria-label={localize('com_ui_filex_upload_selected')}>
            {files.map(({ id, file, relativePath }) => (
              <li key={id}>
                <p>{relativePath}</p>
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_filex_upload_file_size', {
                    bytes: file.size.toLocaleString(),
                  })}
                </p>
                {confirmedFiles.some((path) => pathKey(path) === pathKey(relativePath)) && (
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_filex_upload_file_confirmed')}
                  </p>
                )}
                {uncertainFiles.some((path) => pathKey(path) === pathKey(relativePath)) && (
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_filex_upload_file_uncertain')}
                  </p>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={upload.isLoading}
                  aria-label={localize('com_ui_filex_upload_remove', { name: relativePath })}
                  onClick={() => {
                    setFiles((current) => current.filter((item) => item.id !== id));
                    setConfirmedFiles((current) => current.filter((path) => path !== relativePath));
                    setUncertainFiles((current) => current.filter((path) => path !== relativePath));
                    upload.reset();
                  }}
                >
                  {localize('com_ui_filex_upload_remove', { name: relativePath })}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {tooLarge && <Alert variant="error">{localize('com_ui_filex_upload_too_large')}</Alert>}
        {hasUnsafePath && (
          <Alert variant="error">{localize('com_ui_filex_upload_invalid_path')}</Alert>
        )}
        {duplicatePaths && (
          <Alert variant="error">{localize('com_ui_filex_upload_duplicate_names')}</Alert>
        )}
        {confirmedFiles.length > 0 && (
          <div role="status">
            <p>
              {localize('com_ui_filex_upload_confirmed_count', { count: confirmedFiles.length })}
            </p>
            <ul>
              {confirmedFiles.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          </div>
        )}
        {upload.isLoading && <p role="status">{localize('com_ui_filex_upload_busy')}</p>}
        {upload.isSuccess && !stopped && confirmedFiles.length === files.length && (
          <p role="status">{localize('com_ui_filex_upload_confirmed')}</p>
        )}
        {(upload.isError || stopped) && (
          <Alert variant="error">{localize('com_ui_filex_upload_unconfirmed')}</Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            {localize(upload.isLoading ? 'com_ui_filex_upload_stop' : 'com_ui_close')}
          </Button>
          <Button
            disabled={
              pendingFiles.length === 0 ||
              tooLarge ||
              hasUnsafePath ||
              duplicatePaths ||
              upload.isLoading ||
              uncertainFiles.some((path) =>
                pendingFiles.some((item) => pathKey(item.relativePath) === pathKey(path)),
              )
            }
            onClick={() => {
              if (pendingFiles.length > 0) {
                setStopped(false);
                controller.current = new AbortController();
                upload.mutate(pendingFiles);
              }
            }}
          >
            {localize('com_ui_filex_upload')}
          </Button>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
