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

function formatUploadSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const formatted = Number.isInteger(value) ? `${value}` : value.toFixed(1).replace(/\.0$/, '');
  return `${formatted} ${units[unit]}`;
}

async function hasSameContents(first: File, second: File): Promise<boolean> {
  if (
    first.size !== second.size ||
    first.lastModified !== second.lastModified ||
    first.type !== second.type
  ) {
    return false;
  }

  try {
    const readFile = (file: File) =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => {
          if (reader.result instanceof ArrayBuffer) resolve(reader.result);
          else reject(new Error('Unable to read file contents'));
        });
        reader.addEventListener('error', () =>
          reject(reader.error ?? new Error('Unable to read file contents')),
        );
        reader.readAsArrayBuffer(file);
      });
    const [firstContents, secondContents] = await Promise.all([readFile(first), readFile(second)]);
    const firstBytes = new Uint8Array(firstContents);
    const secondBytes = new Uint8Array(secondContents);
    return firstBytes.every((byte, index) => byte === secondBytes[index]);
  } catch {
    return false;
  }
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
  const nextSelectedFileId = useRef(0);
  const selectionQueue = useRef(Promise.resolve());
  const pendingSelections = useRef(0);
  const selectionRevision = useRef(0);
  const selectedFiles = useRef<SelectedFile[]>([]);
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [confirmedFiles, setConfirmedFiles] = useState<string[]>([]);
  const [uncertainFiles, setUncertainFiles] = useState<string[]>([]);
  const [dropError, setDropError] = useState(false);
  const [readingDrop, setReadingDrop] = useState(false);
  const [checkingSelection, setCheckingSelection] = useState(false);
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
        if (mounted.current) setConfirmedFiles((paths) => [...new Set([...paths, relativePath])]);
      }
      return selected.map(({ relativePath }) => relativePath);
    },
    onSettled: async () => {
      if (!mounted.current) return;
      await client.invalidateQueries([QueryKeys.filexFiles, userId, projectId]);
      if (mounted.current) onRefresh();
    },
  });

  const resetSelection = () => {
    selectionRevision.current += 1;
    pendingSelections.current = 0;
    selectedFiles.current = [];
    setFiles([]);
    nextSelectedFileId.current = 0;
    if (filesInput.current) filesInput.current.value = '';
    if (folderInput.current) folderInput.current.value = '';
    if (cameraInput.current) cameraInput.current.value = '';
    setConfirmedFiles([]);
    setUncertainFiles([]);
    setDropError(false);
    setReadingDrop(false);
    setCheckingSelection(false);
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
    const revision = selectionRevision.current;
    setDropError(false);
    const commit = (additions: SelectedFile[]) => {
      if (additions.length === 0) return;
      const replacedPaths = new Set(additions.map(({ relativePath }) => pathKey(relativePath)));
      selectedFiles.current = [...selectedFiles.current, ...additions];
      setFiles(selectedFiles.current);
      setConfirmedFiles((paths) => paths.filter((path) => !replacedPaths.has(pathKey(path))));
      setUncertainFiles((paths) => paths.filter((path) => !replacedPaths.has(pathKey(path))));
      setDropError(false);
      setStopped(false);
      upload.reset();
    };
    const seenPaths = new Set(
      selectedFiles.current.map(({ relativePath }) => pathKey(relativePath)),
    );
    const hasPathCollision = incoming.some(({ relativePath }) => {
      const key = pathKey(relativePath);
      if (seenPaths.has(key)) return true;
      seenPaths.add(key);
      return false;
    });

    if (pendingSelections.current === 0 && !hasPathCollision) {
      commit(incoming.map((item) => ({ ...item, id: nextSelectedFileId.current++ })));
      return;
    }

    pendingSelections.current += 1;
    setCheckingSelection(true);
    const processSelection = async () => {
      try {
        if (!mounted.current || revision !== selectionRevision.current) return;

        const additions: SelectedFile[] = [];
        for (const item of incoming) {
          const key = pathKey(item.relativePath);
          const samePath = [...selectedFiles.current, ...additions].filter(
            (selected) => pathKey(selected.relativePath) === key,
          );
          let alreadySelected = false;
          for (const selected of samePath) {
            if (await hasSameContents(item.file, selected.file)) {
              alreadySelected = true;
              break;
            }
            if (!mounted.current || revision !== selectionRevision.current) return;
          }
          if (!alreadySelected) {
            additions.push({ ...item, id: nextSelectedFileId.current++ });
          }
        }

        if (!mounted.current || revision !== selectionRevision.current) return;
        commit(additions);
      } finally {
        if (revision === selectionRevision.current) {
          pendingSelections.current = Math.max(0, pendingSelections.current - 1);
          if (mounted.current) setCheckingSelection(pendingSelections.current > 0);
        }
      }
    };
    selectionQueue.current = selectionQueue.current
      .then(processSelection, processSelection)
      .catch(() => {
        if (mounted.current && revision === selectionRevision.current) {
          commit(incoming.map((item) => ({ ...item, id: nextSelectedFileId.current++ })));
        }
      });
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
  const uploadComplete =
    upload.isSuccess && !stopped && files.length > 0 && confirmedFiles.length === files.length;
  const selectionValid =
    files.length > 0 &&
    !tooLarge &&
    !hasUnsafePath &&
    !duplicatePaths &&
    !checkingSelection &&
    !files.some(({ relativePath }) =>
      uncertainFiles.some((path) => pathKey(path) === pathKey(relativePath)),
    );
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
        aria-describedby={uploadComplete ? 'filex-upload-complete' : 'filex-upload-destination'}
        className="w-11/12 max-w-lg p-5"
      >
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_ui_filex_upload')}</OGDialogTitle>
        </OGDialogHeader>
        {uploadComplete ? (
          <>
            <Alert id="filex-upload-complete" variant="success" role="status" size="roomy">
              <span className="font-semibold">{localize('com_ui_filex_upload_success')}</span>
            </Alert>
            <ul className="space-y-2" aria-label={localize('com_ui_filex_upload_selected')}>
              {confirmedFiles.map((path) => (
                <li className="border-border-light rounded-lg border p-3 break-words" key={path}>
                  {path}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p id="filex-upload-destination">
              {localize('com_ui_filex_upload_destination_display', { name: session.displayName })}
            </p>
            <p>
              {localize('com_ui_filex_upload_limit_display', {
                size: formatUploadSize(maxUploadBytes),
              })}
            </p>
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
                      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
                      file.name,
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
            {selectionValid && !upload.isLoading && !upload.isError && !stopped && (
              <Alert variant="success" role="status">
                {localize(
                  files.length === 1
                    ? 'com_ui_filex_upload_selected_count_one'
                    : 'com_ui_filex_upload_selected_count_other',
                  { count: files.length },
                )}
              </Alert>
            )}
            {files.length > 0 && (
              <ul className="space-y-2" aria-label={localize('com_ui_filex_upload_selected')}>
                {files.map(({ id, file, relativePath }) => {
                  const confirmed = confirmedFiles.some(
                    (path) => pathKey(path) === pathKey(relativePath),
                  );
                  const uncertain = uncertainFiles.some(
                    (path) => pathKey(path) === pathKey(relativePath),
                  );
                  return (
                    <li
                      className="border-border-light flex items-start justify-between gap-3 rounded-lg border p-3"
                      key={id}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium break-words">{relativePath}</p>
                        <p className="text-text-secondary text-sm">
                          {localize('com_ui_filex_upload_file_size_display', {
                            size: formatUploadSize(file.size),
                          })}
                        </p>
                        {confirmed && (
                          <p className="text-status-success text-sm">
                            {localize('com_ui_filex_upload_file_confirmed')}
                          </p>
                        )}
                        {uncertain && (
                          <p className="text-status-error text-sm">
                            {localize('com_ui_filex_upload_file_uncertain')}
                          </p>
                        )}
                      </div>
                      {!confirmed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={upload.isLoading}
                          aria-label={localize('com_ui_filex_upload_remove', {
                            name: relativePath,
                          })}
                          onClick={() => {
                            selectedFiles.current = selectedFiles.current.filter(
                              (item) => item.id !== id,
                            );
                            setFiles(selectedFiles.current);
                            setConfirmedFiles((current) =>
                              current.filter((path) => path !== relativePath),
                            );
                            setUncertainFiles((current) =>
                              current.filter((path) => path !== relativePath),
                            );
                            upload.reset();
                          }}
                        >
                          {localize('com_ui_filex_upload_remove_button')}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {checkingSelection && (
              <p role="status">{localize('com_ui_filex_upload_checking_selection')}</p>
            )}
            {tooLarge && <Alert variant="error">{localize('com_ui_filex_upload_too_large')}</Alert>}
            {hasUnsafePath && (
              <Alert variant="error">{localize('com_ui_filex_upload_invalid_path')}</Alert>
            )}
            {duplicatePaths && (
              <Alert variant="error">{localize('com_ui_filex_upload_duplicate_names')}</Alert>
            )}
            {upload.isLoading && <p role="status">{localize('com_ui_filex_upload_busy')}</p>}
            {(upload.isError || stopped) && (
              <Alert variant="error">{localize('com_ui_filex_upload_unconfirmed')}</Alert>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            {localize(upload.isLoading ? 'com_ui_filex_upload_stop' : 'com_ui_close')}
          </Button>
          {!uploadComplete && (
            <Button
              disabled={
                pendingFiles.length === 0 ||
                tooLarge ||
                hasUnsafePath ||
                duplicatePaths ||
                checkingSelection ||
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
          )}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
