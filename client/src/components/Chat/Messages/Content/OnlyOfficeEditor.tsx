import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, LoaderCircle } from 'lucide-react';
import { Button } from '@librechat/client';
import { useFileDownload, useCreateOnlyOfficeSession, useOnlyOfficeSession } from '~/data-provider';
import { useMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import { useLocalize } from '~/hooks';

interface OnlyOfficeEditorInstance {
  destroyEditor?: () => void;
}

interface OnlyOfficeDocsApi {
  DocEditor: new (id: string, config: Record<string, unknown>) => OnlyOfficeEditorInstance;
}

declare global {
  interface Window {
    DocsAPI?: OnlyOfficeDocsApi;
  }
}

interface OnlyOfficeEditorProps {
  fileId: string;
  conversationId: string;
  fileName: string;
}

function loadDocsApi(documentServerUrl: string): Promise<void> {
  if (window.DocsAPI) return Promise.resolve();
  const source = `${documentServerUrl.replace(/\/$/, '')}/web-apps/apps/api/documents/api.js`;
  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(
      `script[data-onlyoffice-api="${source}"]`,
    );
    if (script?.dataset.loaded === 'true') {
      reject(new Error('ONLYOFFICE_API_LOAD_FAILED'));
      return;
    }
    let shouldAppend = false;
    if (!script) {
      script = document.createElement('script');
      script.src = source;
      script.async = true;
      script.dataset.onlyofficeApi = source;
      shouldAppend = true;
    }
    script.addEventListener(
      'load',
      () => {
        script!.dataset.loaded = 'true';
        if (window.DocsAPI) resolve();
        else reject(new Error('ONLYOFFICE_API_LOAD_FAILED'));
      },
      { once: true },
    );
    script.addEventListener(
      'error',
      () => {
        script?.remove();
        reject(new Error('ONLYOFFICE_API_LOAD_FAILED'));
      },
      { once: true },
    );
    if (shouldAppend) document.head.append(script);
  });
}

export default function OnlyOfficeEditor({
  fileId,
  conversationId,
  fileName,
}: OnlyOfficeEditorProps) {
  const localize = useLocalize();
  const { useUser } = useMessagePartsHost();
  const user = useUser();
  const mountRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<OnlyOfficeEditorInstance | null>(null);
  const [editorLoadFailed, setEditorLoadFailed] = useState(false);
  const createSession = useCreateOnlyOfficeSession();
  const session = useOnlyOfficeSession(createSession.data?.sessionId);
  const { refetch: downloadSavedCopy } = useFileDownload(
    user?.id ?? '',
    session.data?.resultFileId,
    { direct: false },
  );

  useEffect(() => {
    let cancelled = false;
    const response = createSession.data;
    if (!response || !mountRef.current) return;
    setEditorLoadFailed(false);
    void loadDocsApi(response.documentServerUrl)
      .then(() => {
        if (cancelled || !mountRef.current || !window.DocsAPI) return;
        editorRef.current = new window.DocsAPI.DocEditor(
          mountRef.current.id,
          response.editorConfig,
        );
      })
      .catch(() => {
        if (!cancelled) setEditorLoadFailed(true);
      });
    return () => {
      cancelled = true;
      editorRef.current?.destroyEditor?.();
      editorRef.current = null;
    };
  }, [createSession.data]);

  const openEditor = useCallback(() => {
    createSession.mutate({ fileId, conversationId });
  }, [conversationId, createSession, fileId]);

  const saveCopy = useCallback(async () => {
    const result = await downloadSavedCopy();
    if (!result.data) return;
    const anchor = document.createElement('a');
    anchor.href = result.data;
    anchor.download = session.data?.filename ?? `Edited ${fileName}`;
    anchor.click();
  }, [downloadSavedCopy, fileName, session.data?.filename]);

  const sessionStarted = !!createSession.data;
  const editorError = createSession.isError || editorLoadFailed;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {!sessionStarted ? (
        <div className="bg-surface-secondary flex min-h-56 flex-1 flex-col items-center justify-center gap-3 rounded-lg p-6">
          <p className="text-text-secondary text-sm">{localize('com_ui_onlyoffice_ready')}</p>
          <Button
            type="button"
            onClick={openEditor}
            disabled={createSession.isLoading}
            className="inline-flex items-center gap-2"
          >
            {createSession.isLoading ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <ExternalLink className="size-4" aria-hidden="true" />
            )}
            {localize('com_ui_onlyoffice_open')}
          </Button>
          {createSession.isError && (
            <p className="text-text-secondary text-sm" role="alert">
              {localize('com_ui_onlyoffice_failed')}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between gap-3">
            <p className="text-text-secondary text-sm" aria-live="polite">
              {session.data?.state === 'saved'
                ? localize('com_ui_onlyoffice_saved')
                : localize('com_ui_onlyoffice_save_hint')}
            </p>
            {session.data?.state === 'saved' && session.data.resultFileId && (
              <Button type="button" variant="outline" size="sm" onClick={() => void saveCopy()}>
                <Download className="mr-2 size-4" aria-hidden="true" />
                {localize('com_ui_onlyoffice_download_copy')}
              </Button>
            )}
          </div>
          {editorError && (
            <p className="text-text-secondary text-sm" role="alert">
              {localize('com_ui_onlyoffice_failed')}
            </p>
          )}
          <div
            id={`onlyoffice-editor-${createSession.data.sessionId}`}
            ref={mountRef}
            className="border-border-light min-h-0 flex-1 overflow-hidden rounded-lg border"
          />
        </>
      )}
    </div>
  );
}
