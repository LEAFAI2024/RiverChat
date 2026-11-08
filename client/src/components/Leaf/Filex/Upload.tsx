import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from '@librechat/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import type { FilexNativeSession } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export default function Upload({
  userId,
  projectId,
  session,
  maxUploadBytes,
  onRefresh,
}: {
  userId: string;
  projectId: string;
  session: FilexNativeSession;
  maxUploadBytes: number;
  onRefresh: () => void;
}) {
  const localize = useLocalize();
  const client = useQueryClient();
  const controller = useRef<AbortController>();
  const trigger = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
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
    mutationFn: async (selected: File) => {
      controller.current = new AbortController();
      const receipt = await dataService.uploadFilexFile(
        projectId,
        session.resourceId,
        selected,
        controller.current.signal,
      );
      if (
        receipt.name !== selected.name ||
        receipt.path !== selected.name ||
        receipt.size !== selected.size ||
        !/^[a-f0-9]{64}$/.test(receipt.sha256)
      )
        throw new Error('FILEX_UPLOAD_UNCONFIRMED');
      return receipt;
    },
    onSettled: async () => {
      if (!mounted.current) return;
      await client.invalidateQueries([QueryKeys.filexFiles, userId, projectId]);
      if (mounted.current) onRefresh();
    },
  });
  const close = () => {
    if (upload.isLoading) {
      setStopped(true);
      controller.current?.abort();
    } else {
      setOpen(false);
      setFile(null);
      setStopped(false);
      upload.reset();
      trigger.current?.focus();
    }
  };
  return (
    <>
      <div className="border-border-light flex shrink-0 justify-end border-b px-4 py-2">
        <Button
          ref={trigger}
          variant="outline"
          aria-expanded={open}
          aria-controls="filex-upload-panel"
          onClick={() => setOpen(true)}
        >
          {localize('com_ui_filex_upload')}
        </Button>
      </div>
      {open && (
        <section
          id="filex-upload-panel"
          aria-labelledby="filex-upload-title"
          aria-describedby="filex-upload-destination"
          className="border-border-light flex max-h-[60dvh] shrink-0 flex-col gap-4 overflow-y-auto border-b p-4"
        >
          <h2 id="filex-upload-title" className="text-lg font-semibold">
            {localize('com_ui_filex_upload')}
          </h2>
          <p id="filex-upload-destination">
            {localize('com_ui_filex_upload_destination')}: {session.displayName}
          </p>
          <p>{localize('com_ui_filex_upload_limit', { bytes: maxUploadBytes.toLocaleString() })}</p>
          <label className="flex flex-col gap-2">
            {localize('com_ui_filex_upload_choose')}
            <input
              type="file"
              disabled={upload.isLoading}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setStopped(false);
                upload.reset();
              }}
            />
          </label>
          {file && file.size > maxUploadBytes && (
            <Alert variant="error">{localize('com_ui_nextcloud_file_too_large')}</Alert>
          )}
          {upload.isLoading && <p role="status">{localize('com_ui_filex_upload_busy')}</p>}
          {upload.isSuccess && !stopped && (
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
                !file ||
                file.size > maxUploadBytes ||
                upload.isLoading ||
                (upload.isSuccess && !stopped)
              }
              onClick={() => {
                if (file) {
                  setStopped(false);
                  upload.mutate(file);
                }
              }}
            >
              {localize('com_ui_filex_upload')}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
