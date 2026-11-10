import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { Download, LoaderCircle } from 'lucide-react';
import { useFileDownload, useCreateOnlyOfficeSession, useOnlyOfficeSession } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';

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
  mode: 'view' | 'edit';
}

function loadDocsApi(documentServerUrl: string): Promise<void> {
  if (window.DocsAPI) return Promise.resolve();
  const source = `${documentServerUrl.replace(/\/$/, '')}/web-apps/apps/api/documents/api.js`;
  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(
      `script[data-onlyoffice-api="${source}"]`,
    );
    if (script?.dataset.loaded === 'true') {
      script.remove();
      script = null;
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
        if (window.DocsAPI) {
          script!.dataset.loaded = 'true';
          resolve();
        } else {
          script?.remove();
          reject(new Error('ONLYOFFICE_API_LOAD_FAILED'));
        }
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
  mode,
}: OnlyOfficeEditorProps) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const mountRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<OnlyOfficeEditorInstance | null>(null);
  const sessionStartedRef = useRef(false);
  const [editorLoadFailed, setEditorLoadFailed] = useState(false);
  const createSession = useCreateOnlyOfficeSession();
  const session = useOnlyOfficeSession(createSession.data?.sessionId, {
    pollWhileOpen: mode === 'edit',
  });
  const { refetch: downloadSavedCopy } = useFileDownload(
    user?.id ?? '',
    session.data?.resultFileId,
    { direct: false },
  );

  useEffect(() => {
    const response = createSession.data;
    if (!response) return;

    let documentServerOrigin: string;
    try {
      documentServerOrigin = new URL(response.documentServerUrl).origin;
    } catch {
      return;
    }

    const onOfficeSelection = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      const selection = data?.selection as Record<string, unknown> | undefined;
      const context = data?.context;
      if (
        event.origin !== documentServerOrigin ||
        !data ||
        data.type !== 'LEAF_OFFICE_SELECTION' ||
        data.sessionId !== response.sessionId ||
        data.conversationId !== conversationId ||
        !['word', 'spreadsheet', 'presentation'].includes(String(data.kind)) ||
        typeof context !== 'string' ||
        context.length === 0 ||
        context.length > 12_000 ||
        (data.kind === 'spreadsheet' &&
          (!selection ||
            typeof selection.sheet !== 'string' ||
            selection.sheet.length === 0 ||
            selection.sheet.length > 256 ||
            typeof selection.range !== 'string' ||
            selection.range.length === 0 ||
            selection.range.length > 256 ||
            !Number.isInteger(selection.cellCount) ||
            (selection.cellCount as number) < 1 ||
            (selection.cellCount as number) > 1_000_000))
      ) {
        return;
      }

      const channel = new BroadcastChannel('leaf-office-selection-v1');
      channel.postMessage({
        conversationId,
        fileName: fileName.slice(0, 512),
        context,
      });
      channel.close();
    };

    window.addEventListener('message', onOfficeSelection);
    return () => window.removeEventListener('message', onOfficeSelection);
  }, [conversationId, createSession.data, fileName]);

  useEffect(() => {
    if (sessionStartedRef.current) return;
    sessionStartedRef.current = true;
    createSession.mutate({ fileId, conversationId, mode });
  }, [conversationId, createSession, fileId, mode]);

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

  const saveCopy = useCallback(async () => {
    const result = await downloadSavedCopy();
    if (!result.data) return;
    const anchor = document.createElement('a');
    anchor.href = result.data;
    anchor.download = session.data?.filename ?? `Edited ${fileName}`;
    anchor.click();
  }, [downloadSavedCopy, fileName, session.data?.filename]);

  const retry = useCallback(() => {
    editorRef.current?.destroyEditor?.();
    editorRef.current = null;
    setEditorLoadFailed(false);
    sessionStartedRef.current = true;
    createSession.reset();
    createSession.mutate({ fileId, conversationId, mode });
  }, [conversationId, createSession, fileId, mode]);

  if (createSession.isLoading && !createSession.data) {
    return (
      <div className="bg-surface-secondary flex min-h-56 flex-1 items-center justify-center gap-3 rounded-lg p-6">
        <LoaderCircle className="text-text-secondary size-5 animate-spin" aria-hidden="true" />
        <span className="text-text-secondary text-sm">{localize('com_ui_loading')}</span>
      </div>
    );
  }

  if (createSession.isError) {
    return (
      <div className="bg-surface-secondary flex min-h-56 flex-1 flex-col items-center justify-center gap-3 rounded-lg p-6">
        <p className="text-text-secondary text-sm" role="alert">
          {localize('com_ui_onlyoffice_failed')}
        </p>
        <Button type="button" variant="outline" onClick={retry}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  if (!createSession.data) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {mode === 'edit' && session.data?.state === 'saved' && session.data.resultFileId && (
        <div className="flex shrink-0 justify-end px-2 py-1">
          <Button type="button" variant="outline" size="sm" onClick={() => void saveCopy()}>
            <Download className="mr-2 size-4" aria-hidden="true" />
            {localize('com_ui_onlyoffice_download_copy')}
          </Button>
        </div>
      )}
      {editorLoadFailed && (
        <div className="flex items-center gap-3" role="alert">
          <p className="text-text-secondary text-sm">{localize('com_ui_onlyoffice_failed')}</p>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      <div
        id={`onlyoffice-editor-${createSession.data.sessionId}`}
        ref={mountRef}
        className="min-h-0 flex-1 overflow-hidden"
      />
    </div>
  );
}
