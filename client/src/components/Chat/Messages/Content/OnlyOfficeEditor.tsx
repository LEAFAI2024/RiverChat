import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { useMutation } from '@tanstack/react-query';
import { Download, LoaderCircle } from 'lucide-react';
import { MutationKeys } from 'librechat-data-provider';
import {
  acknowledgeOnlyOfficeFilexSave,
  getPendingOnlyOfficeFilexSave,
  OnlyOfficeForceSaveNoChangesError,
} from 'librechat-data-provider';
import type { CreateOnlyOfficeSessionInput } from 'librechat-data-provider';
import type { OfficeApplyCommand, OfficeSelectionTarget } from './officeAssistant';
import type { ReadOfficeSelection } from './officeAssistant';
import {
  useFileDownload,
  useCreateOnlyOfficeSession,
  useOnlyOfficeSession,
  useSaveOnlyOfficeSession,
} from '~/data-provider';
import { OfficeFilexSaveUnconfirmedError, saveOfficeResultToFilex } from './officeFilexSave';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { MAX_OFFICE_APPLY_CHARS, MAX_OFFICE_CONTEXT_CHARS } from './officeAssistant';
import { officeApplyErrorCode } from './officeAssistant';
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
  requestInput: CreateOnlyOfficeSessionInput;
  conversationId: string;
  fileName: string;
  mode: 'view' | 'edit';
  onOfficeContextChange?: (context: string) => void;
  onOfficeTargetChange?: (target: OfficeSelectionTarget | null) => void;
  onReadSelectionReady?: (reader: ReadOfficeSelection | null) => void;
  onSaveHandlerReady?: (
    handler: (() => Promise<{ path: string; acknowledge: () => Promise<void> } | void>) | null,
  ) => void;
  onFilexSaveControlReady?: (control: { save: () => void; isSaving: boolean } | null) => void;
  onRecoveryReady?: (available: boolean) => void;
  onRecoveryError?: () => void;
  onApplyHandlerReady?: (
    handler: ((command: OfficeApplyCommand) => Promise<boolean>) | null,
  ) => void;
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

function parseOfficeTarget(
  kind: unknown,
  selection: Record<string, unknown> | undefined,
): OfficeSelectionTarget | null {
  if (kind === 'spreadsheet') {
    if (
      !selection ||
      !Number.isSafeInteger(selection.captureRevision) ||
      (selection.captureRevision as number) < 1 ||
      typeof selection.sheet !== 'string' ||
      typeof selection.range !== 'string' ||
      !Number.isInteger(selection.cellCount) ||
      (selection.cellCount as number) < 1
    ) {
      return null;
    }
    return {
      kind,
      sheet: selection.sheet,
      range: selection.range,
      cellCount: selection.cellCount as number,
      captureRevision: selection.captureRevision as number,
      ...(typeof selection.contextComplete === 'boolean'
        ? { contextComplete: selection.contextComplete }
        : {}),
      ...(typeof selection.value === 'string' ? { value: selection.value } : {}),
      ...(typeof selection.formula === 'string' ? { formula: selection.formula } : {}),
      ...(Array.isArray(selection.values) &&
      selection.values.every(
        (row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'),
      )
        ? { values: selection.values as string[][] }
        : {}),
      ...(Array.isArray(selection.formulas) &&
      selection.formulas.every(
        (row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'),
      )
        ? { formulas: selection.formulas as string[][] }
        : {}),
    };
  }
  if (
    (kind === 'word' || kind === 'presentation') &&
    selection &&
    Number.isSafeInteger(selection.captureRevision) &&
    (selection.captureRevision as number) >= 1 &&
    typeof selection.selectedText === 'string'
  ) {
    return {
      kind,
      selectedText: selection.selectedText,
      captureRevision: selection.captureRevision as number,
    };
  }
  return null;
}

export default function OnlyOfficeEditor({
  requestInput,
  conversationId,
  fileName,
  mode,
  onOfficeContextChange,
  onReadSelectionReady,
  onOfficeTargetChange,
  onSaveHandlerReady,
  onFilexSaveControlReady,
  onRecoveryReady,
  onRecoveryError,
  onApplyHandlerReady,
}: OnlyOfficeEditorProps) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const mountRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<OnlyOfficeEditorInstance | null>(null);
  const unconfirmedSaveRef = useRef<OfficeFilexSaveUnconfirmedError | null>(null);
  const saveHandlerRef = useRef<
    | (() => Promise<{ path: string; acknowledge: () => Promise<void>; recovered: boolean } | void>)
    | null
  >(null);
  const officePortRef = useRef<MessagePort | null>(null);
  const pendingApplyRef = useRef(new Map<string, (accepted: boolean) => void>());
  const sessionStartedRef = useRef(false);
  const dirtyReceipt = useRef<string | undefined>();
  const latestReceipt = useRef<string | undefined>();
  const [pendingSave, setPendingSave] = useState(false);
  const [saveHandlerReady, setSaveHandlerReady] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const [editorLoadFailed, setEditorLoadFailed] = useState(false);
  const createSession = useCreateOnlyOfficeSession();
  const saveSession = useSaveOnlyOfficeSession();
  const saveAsync = saveSession.mutateAsync;
  const sessionId = createSession.data?.sessionId;
  const sourceKind = requestInput.sourceKind;
  const projectId = sourceKind === 'filex' ? requestInput.projectId : '';
  const resourceId = sourceKind === 'filex' ? requestInput.resourceId : '';
  const sourcePath = sourceKind === 'filex' ? requestInput.path : '';
  const userId = user?.id ?? '';
  useEffect(() => {
    if (mode !== 'edit' || !sessionId || sourceKind !== 'filex') return;
    const controller = new AbortController();
    onRecoveryReady?.(false);
    void getPendingOnlyOfficeFilexSave(sessionId, controller.signal)
      .then((operation) => {
        if (!controller.signal.aborted) onRecoveryReady?.(operation !== null);
      })
      .catch(() => {
        if (!controller.signal.aborted) onRecoveryError?.();
      });
    return () => {
      controller.abort();
    };
  }, [mode, onRecoveryError, onRecoveryReady, sessionId, sourceKind]);
  useEffect(() => {
    if (mode !== 'edit' || !sessionId) return;
    let pending: AbortController | null = null;
    let active = true;
    const saveHandler = async () => {
      if (pending) throw new Error('ONLYOFFICE_SAVE_IN_PROGRESS');
      if (sourceKind !== 'filex') {
        await saveAsync(sessionId);
        return;
      }
      if (!userId) throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
      const session = captureLeafSession(userId);
      if (!isLeafSessionCurrent(session)) throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
      const controller = new AbortController();
      pending = controller;
      try {
        const pendingOperation = await getPendingOnlyOfficeFilexSave(sessionId, controller.signal);
        if (controller.signal.aborted || !isLeafSessionCurrent(session)) {
          throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
        }
        const unconfirmed = unconfirmedSaveRef.current;
        if (unconfirmed && pendingOperation?.destinationPath !== unconfirmed.destination) {
          throw unconfirmed;
        }
        const result = pendingOperation ?? (await saveAsync(sessionId));
        if (controller.signal.aborted || !isLeafSessionCurrent(session)) {
          throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
        }
        const saved = await saveOfficeResultToFilex({
          userId,
          projectId,
          resourceId,
          sourcePath,
          resultFileId: result.resultFileId,
          sessionId,
          ...(pendingOperation ? { pendingOperation } : {}),
          signal: controller.signal,
        });
        unconfirmedSaveRef.current = null;
        return {
          path: saved.receipt.path,
          recovered: pendingOperation !== null,
          acknowledge: async () => {
            if (!active || controller.signal.aborted || !isLeafSessionCurrent(session)) {
              throw new Error('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
            }
            await acknowledgeOnlyOfficeFilexSave(sessionId, saved.operationId, controller.signal);
          },
        };
      } catch (error) {
        if (error instanceof OfficeFilexSaveUnconfirmedError) unconfirmedSaveRef.current = error;
        throw error;
      } finally {
        if (pending === controller) pending = null;
      }
    };
    saveHandlerRef.current = saveHandler;
    setSaveHandlerReady(true);
    onSaveHandlerReady?.(saveHandler);
    return () => {
      active = false;
      pending?.abort();
      if (saveHandlerRef.current === saveHandler) saveHandlerRef.current = null;
      setSaveHandlerReady(false);
      onSaveHandlerReady?.(null);
    };
  }, [
    mode,
    onSaveHandlerReady,
    projectId,
    resourceId,
    saveAsync,
    sessionId,
    sourceKind,
    sourcePath,
    userId,
  ]);
  const session = useOnlyOfficeSession(createSession.data?.sessionId, {
    pollWhileOpen: mode === 'edit',
  });
  latestReceipt.current = session.data?.resultFileId;
  useEffect(() => {
    if (session.data?.resultFileId && session.data.resultFileId !== dirtyReceipt.current) {
      setPendingSave(false);
    }
  }, [session.data?.resultFileId]);
  const { refetch: downloadSavedCopy } = useFileDownload(
    user?.id ?? '',
    session.data?.resultFileId,
    { direct: false },
  );

  useEffect(() => {
    const response = createSession.data;
    if (!response) return;

    // The plugin is served by RiverChat, inside the cross-origin Docs editor.
    const pluginOrigin = window.location.origin;
    const pendingApply = pendingApplyRef.current;
    let capture: {
      id: string;
      finish: (value: Awaited<ReturnType<ReadOfficeSelection>>) => void;
    } | null = null;

    const onOfficeSelection = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      const selection = data?.selection as Record<string, unknown> | undefined;
      const context = data?.context;
      if (
        event.origin === pluginOrigin &&
        data?.type === 'LEAF_OFFICE_SELECTION_INVALIDATED' &&
        data.sessionId === response.sessionId &&
        data.conversationId === conversationId
      ) {
        onOfficeContextChange?.('');
        onOfficeTargetChange?.(null);
        const channel = new BroadcastChannel('leaf-office-selection-v1');
        channel.postMessage({ conversationId, fileName: fileName.slice(0, 512), context: '' });
        channel.close();
        return;
      }
      if (
        event.origin === pluginOrigin &&
        data?.type === 'LEAF_OFFICE_BRIDGE_CONNECT' &&
        data.sessionId === response.sessionId &&
        data.conversationId === conversationId &&
        event.ports.length === 1
      ) {
        capture?.finish(null);
        officePortRef.current?.close();
        const port = event.ports[0];
        officePortRef.current = port;
        port.onmessage = (portEvent: MessageEvent) => {
          const result = portEvent.data as Record<string, unknown> | null;
          if (capture && result?.type === 'capture-result' && result.requestId === capture.id) {
            const { context, kind, selection } = result;
            capture.finish(
              typeof context === 'string' &&
                context.length > 0 &&
                context.length <= MAX_OFFICE_CONTEXT_CHARS &&
                selection &&
                typeof selection === 'object'
                ? { context, target: parseOfficeTarget(kind, selection as Record<string, unknown>) }
                : null,
            );
            return;
          }
          if (
            result?.type !== 'apply-result' ||
            typeof result.requestId !== 'string' ||
            typeof result.accepted !== 'boolean'
          ) {
            return;
          }
          const resolve = pendingApply.get(result.requestId);
          if (!resolve) return;
          pendingApply.delete(result.requestId);
          if (!result.accepted) {
            console.warn('[ONLYOFFICE] Apply failed:', officeApplyErrorCode(result.code));
          }
          resolve(result.accepted);
        };
        port.start();
        onReadSelectionReady?.(
          () =>
            new Promise((resolve) => {
              capture?.finish(null);
              const id = crypto.randomUUID();
              const timer = window.setTimeout(() => capture?.finish(null), 3000);
              capture = {
                id,
                finish: (value) => {
                  window.clearTimeout(timer);
                  capture = null;
                  resolve(value);
                },
              };
              port.postMessage({ type: 'capture', requestId: id });
            }),
        );
        if (mode !== 'edit') return;
        onApplyHandlerReady?.(
          (command) =>
            new Promise((resolve) => {
              if (
                command.requestId.length > 128 ||
                command.text.length === 0 ||
                command.text.length > MAX_OFFICE_APPLY_CHARS
              ) {
                resolve(false);
                return;
              }
              const timer = window.setTimeout(() => {
                pendingApply.delete(command.requestId);
                console.warn('[ONLYOFFICE] Apply failed:', 'APPLY_TIMEOUT');
                resolve(false);
              }, 15_000);
              pendingApply.set(command.requestId, (accepted) => {
                window.clearTimeout(timer);
                resolve(accepted);
              });
              port.postMessage({ type: 'apply', ...command });
            }),
        );
        return;
      }
      if (
        event.origin !== pluginOrigin ||
        !data ||
        data.type !== 'LEAF_OFFICE_SELECTION' ||
        data.sessionId !== response.sessionId ||
        data.conversationId !== conversationId ||
        !['word', 'spreadsheet', 'presentation'].includes(String(data.kind)) ||
        typeof context !== 'string' ||
        context.length === 0 ||
        context.length > MAX_OFFICE_CONTEXT_CHARS ||
        !selection ||
        !Number.isSafeInteger(selection.captureRevision) ||
        (selection.captureRevision as number) < 1 ||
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
      onOfficeContextChange?.(context);
      const target = parseOfficeTarget(data?.kind, selection);
      onOfficeTargetChange?.(target);
      channel.postMessage({
        conversationId,
        fileName: fileName.slice(0, 512),
        context,
      });
      channel.close();
    };

    window.addEventListener('message', onOfficeSelection);
    return () => {
      window.removeEventListener('message', onOfficeSelection);
      officePortRef.current?.close();
      officePortRef.current = null;
      capture?.finish(null);
      onReadSelectionReady?.(null);
      pendingApply.forEach((resolve) => resolve(false));
      pendingApply.clear();
      onApplyHandlerReady?.(null);
      onOfficeTargetChange?.(null);
    };
  }, [
    conversationId,
    createSession.data,
    fileName,
    mode,
    onApplyHandlerReady,
    onOfficeContextChange,
    onOfficeTargetChange,
    onReadSelectionReady,
  ]);

  useEffect(() => {
    if (sessionStartedRef.current) return;
    sessionStartedRef.current = true;
    createSession.mutate(requestInput);
  }, [createSession, requestInput]);

  useEffect(() => {
    let cancelled = false;
    const response = createSession.data;
    if (!response || !mountRef.current) return;
    setEditorReady(false);
    setEditorLoadFailed(false);
    void loadDocsApi(response.documentServerUrl)
      .then(() => {
        if (cancelled || !mountRef.current || !window.DocsAPI) return;
        editorRef.current = new window.DocsAPI.DocEditor(mountRef.current.id, {
          ...response.editorConfig,
          events: {
            onDocumentReady: () => {
              if (!cancelled) setEditorReady(true);
            },
            onError: () => {
              if (!cancelled) {
                setEditorReady(false);
                setEditorLoadFailed(true);
              }
            },
            onDocumentStateChange: (event: { data?: boolean }) => {
              if (event.data === true) {
                dirtyReceipt.current = latestReceipt.current;
                setPendingSave(true);
              }
            },
          },
        });
      })
      .catch(() => {
        if (!cancelled) {
          setEditorReady(false);
          setEditorLoadFailed(true);
        }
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

  const saveToFilex = useMutation({
    mutationKey: [
      MutationKeys.filexUpload,
      user?.id,
      requestInput.sourceKind === 'filex' ? requestInput.projectId : '',
    ],
    mutationFn: async () => {
      if (requestInput.sourceKind !== 'filex' || !saveHandlerRef.current) {
        throw new Error('ONLYOFFICE_FILEX_COPY_UNAVAILABLE');
      }
      const result = await saveHandlerRef.current();
      if (!result) throw new Error('ONLYOFFICE_FILEX_COPY_UNAVAILABLE');
      await result.acknowledge();
      return result;
    },
  });
  const { isLoading: isSavingToFilex, mutate: saveToFilexMutate } = saveToFilex;

  useEffect(() => {
    if (
      requestInput.sourceKind !== 'filex' ||
      mode !== 'edit' ||
      !createSession.data ||
      !editorReady ||
      editorLoadFailed ||
      !saveHandlerReady ||
      !saveHandlerRef.current
    ) {
      onFilexSaveControlReady?.(null);
      return;
    }

    const control = { save: () => saveToFilexMutate(), isSaving: isSavingToFilex };
    onFilexSaveControlReady?.(control);
    return () => onFilexSaveControlReady?.(null);
  }, [
    createSession.data,
    editorLoadFailed,
    editorReady,
    mode,
    onFilexSaveControlReady,
    requestInput.sourceKind,
    saveHandlerReady,
    isSavingToFilex,
    saveToFilexMutate,
  ]);

  const retry = useCallback(() => {
    editorRef.current?.destroyEditor?.();
    editorRef.current = null;
    setEditorReady(false);
    setEditorLoadFailed(false);
    sessionStartedRef.current = true;
    createSession.reset();
    createSession.mutate(requestInput);
  }, [createSession, requestInput]);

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
      {mode === 'edit' &&
        ((requestInput.sourceKind === 'filex' && (saveToFilex.isSuccess || saveToFilex.isError)) ||
          (session.data?.resultFileId && !pendingSave)) && (
          <div className="flex shrink-0 items-center justify-end gap-2 px-2 py-1">
            {requestInput.sourceKind === 'filex' && (
              <>
                {saveToFilex.isSuccess && (
                  <span role="status">
                    {saveToFilex.data.recovered
                      ? `${localize('com_ui_onlyoffice_recovered_copy')} ${saveToFilex.data.path}`
                      : localize('com_ui_onlyoffice_filex_saved')}
                  </span>
                )}
                {saveToFilex.isError && (
                  <span role="alert">
                    {saveToFilex.error instanceof OfficeFilexSaveUnconfirmedError
                      ? `${localize('com_ui_onlyoffice_assistant_save_unconfirmed')} ${saveToFilex.error.destination}`
                      : localize(
                          saveToFilex.error instanceof OnlyOfficeForceSaveNoChangesError
                            ? 'com_ui_onlyoffice_save_no_changes'
                            : 'com_ui_onlyoffice_filex_save_failed',
                        )}
                  </span>
                )}
              </>
            )}
            {session.data?.resultFileId && !pendingSave && (
              <Button type="button" variant="outline" size="sm" onClick={() => void saveCopy()}>
                <Download className="mr-2 size-4" aria-hidden="true" />
                {localize('com_ui_onlyoffice_download_copy')}
              </Button>
            )}
          </div>
        )}
      <div>
        {editorLoadFailed && (
          <div className="flex items-center gap-3" role="alert">
            <p className="text-text-secondary text-sm">{localize('com_ui_onlyoffice_failed')}</p>
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div id={`onlyoffice-editor-${createSession.data.sessionId}`} ref={mountRef} />
      </div>
    </div>
  );
}
