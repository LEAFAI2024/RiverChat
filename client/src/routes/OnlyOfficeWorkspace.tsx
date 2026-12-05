import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@librechat/client';
import { useSearchParams, Navigate } from 'react-router-dom';
import { ContentTypes, dataService, resolveFilexOpenUrl } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type {
  OfficeApplyCommand,
  OfficeSelectionTarget,
  ReadOfficeSelection,
} from '~/components/Chat/Messages/Content/officeAssistant';
import type { OfficeChatRequest } from '~/hooks/Chat/OfficeChatHost';
import {
  captureLeafSession,
  getLeafSessionState,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import OfficeAssistantPanel from '~/components/Chat/Messages/Content/OfficeAssistantPanel';
import { AgentsMapContext, useAgentsMapContext } from '~/Providers/AgentsMapContext';
import OnlyOfficeEditor from '~/components/Chat/Messages/Content/OnlyOfficeEditor';
import { useGetEndpointsQuery, useGetMessagesByConvoId } from '~/data-provider';
import { AuthPending, useAuthContext } from '~/hooks/AuthContext';
import { OfficeChatHost } from '~/hooks/Chat/OfficeChatHost';
import useAgentsMap from '~/hooks/Agents/useAgentsMap';
import { useOfficeStaff } from './useOfficeStaff';
import { useLocalize } from '~/hooks';

function officeReplyText(response: TMessage): string | null {
  const parts = (response.content ?? []).flatMap((part) => {
    if (part.type !== ContentTypes.TEXT) return [];
    if (typeof part.text === 'string') return [part.text];
    return typeof part.text?.value === 'string' ? [part.text.value] : [];
  });
  if (parts.length > 0) return parts.join('');
  return typeof response.text === 'string' && response.text.length > 0 ? response.text : null;
}

function sameOfficeSelectionTarget(
  current: OfficeSelectionTarget | null,
  next: OfficeSelectionTarget | null,
): boolean {
  if (current === next) return true;
  if (!current || !next || current.kind !== next.kind) return false;
  if (current.kind === 'spreadsheet' && next.kind === 'spreadsheet') {
    return (
      current.sheet === next.sheet &&
      current.range === next.range &&
      current.cellCount === next.cellCount &&
      current.contextComplete === next.contextComplete &&
      current.value === next.value &&
      current.formula === next.formula &&
      sameOfficeRows(current.values, next.values) &&
      sameOfficeRows(current.formulas, next.formulas)
    );
  }
  return current.kind !== 'spreadsheet' && next.kind !== 'spreadsheet'
    ? current.selectedText === next.selectedText
    : false;
}

function sameOfficeRows(current?: string[][], next?: string[][]): boolean {
  if (current === next) return true;
  if (!current || !next || current.length !== next.length) return false;
  for (let rowIndex = 0; rowIndex < current.length; rowIndex += 1) {
    const currentRow = current[rowIndex];
    const nextRow = next[rowIndex];
    if (!currentRow || !nextRow || currentRow.length !== nextRow.length) return false;
    for (let columnIndex = 0; columnIndex < currentRow.length; columnIndex += 1) {
      if (currentRow[columnIndex] !== nextRow[columnIndex]) return false;
    }
  }
  return true;
}

function markdownCodeSpan(value: string): string {
  let fence = '`';
  while (value.includes(fence)) fence += '`';
  const content = value.startsWith('`') || value.endsWith('`') ? ` ${value} ` : value;
  return `${fence}${content}${fence}`;
}

export default function OnlyOfficeWorkspace() {
  const { isAuthenticated, user } = useAuthContext();
  useGetEndpointsQuery({ enabled: isAuthenticated && user?.provider === 'leaf' });
  const agentsMap = useAgentsMap({ isAuthenticated });

  return (
    <AgentsMapContext.Provider value={agentsMap}>
      <OnlyOfficeWorkspaceContent />
    </AgentsMapContext.Provider>
  );
}

function OnlyOfficeWorkspaceContent() {
  const [params] = useSearchParams();
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [recoveryState, setRecoveryState] = useState<{
    identity: string;
    available: boolean;
    error?: boolean;
  } | null>(null);
  const [officeContextState, setOfficeContextState] = useState<{
    identity: string;
    value: string;
  } | null>(null);
  const [officeTargetState, setOfficeTargetState] = useState<{
    identity: string;
    value: OfficeSelectionTarget | null;
  } | null>(null);
  const [saveRegistration, setSaveRegistration] = useState<{
    identity: string;
    handler: () => Promise<{ path: string; acknowledge: () => Promise<void> } | void>;
  } | null>(null);
  const [filexSaveRegistration, setFilexSaveRegistration] = useState<{
    identity: string;
    control: { save: () => void; isSaving: boolean };
  } | null>(null);
  const [applyRegistration, setApplyRegistration] = useState<{
    identity: string;
    handler: (command: OfficeApplyCommand) => Promise<boolean>;
  } | null>(null);
  const fileId = params.get('fileId') ?? '';
  const conversationId = params.get('conversationId') ?? '';
  const projectId = params.get('projectId') ?? '';
  const filexPath = params.get('path') ?? '';
  const resourceId = params.get('resourceId') ?? '';
  const fileName = params.get('fileName') ?? '';
  const isFilex = params.get('sourceKind') === 'filex';
  const filexSourceUrl = isFilex
    ? (resolveFilexOpenUrl(
        `/files/open?${new URLSearchParams({ projectId, resourceId, path: filexPath, fileName })}`,
      ) ?? undefined)
    : undefined;
  const isFilexCsv = isFilex && (/\.csv$/i.test(filexPath) || /\.csv$/i.test(fileName));
  const isLeaf = user?.provider === 'leaf';
  const userId = user?.id ?? '';
  const sessionKey = useSyncExternalStore(
    subscribeLeafSession,
    () =>
      isLeaf ? `${getLeafSessionState()}:${captureLeafSession(userId).generation}` : 'external',
    () => 'external',
  );
  const sessionGeneration = captureLeafSession(userId).generation;
  const chatKey = JSON.stringify([
    user?.id ?? '',
    isFilex,
    projectId,
    resourceId,
    filexPath,
    fileId,
    conversationId,
    sessionKey,
  ]);
  const sourceKey = JSON.stringify([chatKey, mode]);
  const chatLifetime = useRef({ key: chatKey, generation: 0 });
  if (chatLifetime.current.key !== chatKey) {
    chatLifetime.current = { key: chatKey, generation: chatLifetime.current.generation + 1 };
  }
  const chatGeneration = chatLifetime.current.generation;
  const chatIdentity = JSON.stringify([chatKey, chatGeneration]);
  const chatIsCurrent = useCallback(
    () =>
      chatLifetime.current.generation === chatGeneration &&
      (!isLeaf || isLeafSessionCurrent({ accountId: userId, generation: sessionGeneration })),
    [chatGeneration, isLeaf, userId, sessionGeneration],
  );
  const sourceLifetime = useRef({ key: sourceKey, generation: 0 });
  if (sourceLifetime.current.key !== sourceKey) {
    sourceLifetime.current = { key: sourceKey, generation: sourceLifetime.current.generation + 1 };
  }
  const generation = sourceLifetime.current.generation;
  const sourceIdentity = JSON.stringify([sourceKey, generation]);
  const selectionReader = useRef<ReadOfficeSelection | null>(null);
  const registerSelectionReader = useCallback((reader: ReadOfficeSelection | null) => {
    selectionReader.current = reader;
  }, []);
  const sourceIsCurrent = useCallback(
    () =>
      sourceLifetime.current.generation === generation &&
      (!isLeaf || isLeafSessionCurrent({ accountId: userId, generation: sessionGeneration })),
    [generation, isLeaf, userId, sessionGeneration],
  );
  const handleOfficeContextChange = useCallback(
    (value: string) =>
      setOfficeContextState((current) => {
        if (!sourceIsCurrent()) return current;
        if (current?.identity === sourceIdentity && current.value === value) return current;
        return { identity: sourceIdentity, value };
      }),
    [sourceIdentity, sourceIsCurrent],
  );
  const readOfficeSelection = useCallback<ReadOfficeSelection>(async () => {
    const result = await selectionReader.current?.();
    return sourceIsCurrent() ? (result ?? null) : null;
  }, [sourceIsCurrent]);
  const handleRecoveryReady = useCallback(
    (available: boolean) => {
      setRecoveryState((current) =>
        sourceIsCurrent() ? { identity: sourceIdentity, available } : current,
      );
    },
    [sourceIdentity, sourceIsCurrent],
  );
  const recoveryAvailable = recoveryState?.identity === sourceIdentity && recoveryState.available;
  const recoveryError = recoveryState?.identity === sourceIdentity && Boolean(recoveryState.error);
  const handleRecoveryError = useCallback(() => {
    setRecoveryState((current) =>
      sourceIsCurrent() ? { identity: sourceIdentity, available: false, error: true } : current,
    );
  }, [sourceIdentity, sourceIsCurrent]);
  const handleOfficeTargetChange = useCallback(
    (value: OfficeSelectionTarget | null) =>
      setOfficeTargetState((current) => {
        if (!sourceIsCurrent()) return current;
        if (current?.identity === sourceIdentity && sameOfficeSelectionTarget(current.value, value))
          return current;
        return { identity: sourceIdentity, value };
      }),
    [sourceIdentity, sourceIsCurrent],
  );
  const handleApplyHandlerReady = useCallback(
    (handler: ((command: OfficeApplyCommand) => Promise<boolean>) | null) => {
      setApplyRegistration((current) => {
        if (!sourceIsCurrent()) return current;
        if (handler) return { identity: sourceIdentity, handler };
        return current?.identity === sourceIdentity ? null : current;
      });
    },
    [sourceIdentity, sourceIsCurrent],
  );
  const officeContext =
    officeContextState?.identity === sourceIdentity ? officeContextState.value : '';
  const officeTarget =
    officeTargetState?.identity === sourceIdentity ? officeTargetState.value : null;
  const applyHandler =
    applyRegistration?.identity === sourceIdentity ? applyRegistration.handler : null;
  const handleSaveHandlerReady = useCallback(
    (
      handler: (() => Promise<{ path: string; acknowledge: () => Promise<void> } | void>) | null,
    ) => {
      setSaveRegistration((current) => {
        if (!sourceIsCurrent()) return current;
        if (handler) return { identity: sourceIdentity, handler };
        return current?.identity === sourceIdentity ? null : current;
      });
    },
    [sourceIdentity, sourceIsCurrent],
  );
  const saveHandler =
    saveRegistration?.identity === sourceIdentity ? saveRegistration.handler : null;
  const handleFilexSaveControlReady = useCallback(
    (control: { save: () => void; isSaving: boolean } | null) => {
      setFilexSaveRegistration((current) => {
        if (!sourceIsCurrent()) return current;
        if (control) return { identity: sourceIdentity, control };
        return current?.identity === sourceIdentity ? null : current;
      });
    },
    [sourceIdentity, sourceIsCurrent],
  );
  const filexSaveControl =
    filexSaveRegistration?.identity === sourceIdentity ? filexSaveRegistration.control : null;
  const hostEventRef = useRef<((event: Record<string, unknown>) => void) | null>(null);
  const handleHostEventReady = useCallback(
    (handler: ((event: Record<string, unknown>) => void) | null) => {
      hostEventRef.current = handler;
    },
    [],
  );
  const staffBinding = useOfficeStaff(projectId, user?.id ?? '', isFilex && isAuthenticated);
  const agentsMap = useAgentsMapContext();
  const agentAvatarUrl = staffBinding
    ? (agentsMap?.[staffBinding.agentId]?.avatar?.filepath ?? null)
    : null;
  const assistantConversationId = isFilex ? (staffBinding?.conversationId ?? '') : conversationId;
  const { data: assistantHistoryMessages } = useGetMessagesByConvoId(assistantConversationId, {
    enabled: Boolean(assistantConversationId),
  });
  const persistSavedDocument = useCallback(
    async (messageId: string, savedPath: string) => {
      if (!isFilex || !assistantConversationId || !chatIsCurrent()) return;
      const fileName = savedPath.split('/').pop() ?? savedPath;
      const baseHref = document.querySelector('base')?.getAttribute('href') || '/';
      const previewUrl = new URL('office-preview', new URL(baseHref, window.location.origin));
      previewUrl.searchParams.set('sourceKind', 'filex');
      previewUrl.searchParams.set('projectId', projectId);
      previewUrl.searchParams.set('path', savedPath);
      previewUrl.searchParams.set('resourceId', resourceId);
      previewUrl.searchParams.set('fileName', fileName);

      const messages = await dataService.getMessagesByConvoId(assistantConversationId);
      if (!chatIsCurrent()) return;
      let targetMessageId = messageId;
      if (messageId === 'filex-recovery') {
        const sourceMarker = `[File: ${params.get('fileName') ?? ''}]`;
        const sourceMessageIds = new Set(
          messages
            .filter(
              (item) =>
                item.isCreatedByUser === true &&
                item.messageId &&
                officeReplyText(item)?.includes(sourceMarker),
            )
            .map((item) => item.messageId),
        );
        const sourceReplies = messages.filter(
          (item) =>
            item.isCreatedByUser === false &&
            typeof item.parentMessageId === 'string' &&
            sourceMessageIds.has(item.parentMessageId),
        );
        const sourceReply = sourceReplies[sourceReplies.length - 1];
        if (!sourceReply?.messageId) throw new Error('ONLYOFFICE_SAVED_DOCUMENT_MESSAGE_NOT_FOUND');
        targetMessageId = sourceReply.messageId;
      }
      const message = messages.find((item) => item.messageId === targetMessageId);
      const textIndex =
        message?.content?.findIndex((part) => part?.type === ContentTypes.TEXT) ?? -1;
      const textPart = textIndex >= 0 ? message?.content?.[textIndex] : undefined;
      if (!message || textPart?.type !== ContentTypes.TEXT) {
        throw new Error('ONLYOFFICE_SAVED_DOCUMENT_MESSAGE_NOT_FOUND');
      }
      const originalText =
        typeof textPart.text === 'string' ? textPart.text : (textPart.text?.value ?? '');
      if (originalText.includes(previewUrl.toString())) return;

      const parentPath = savedPath.includes('/')
        ? savedPath.slice(0, savedPath.lastIndexOf('/'))
        : '';
      const directory = await dataService.listFilexFiles(projectId, parentPath);
      if (!chatIsCurrent()) return;
      const savedEntry = directory.entries.find((entry) => entry.path === savedPath);
      const extension = fileName.includes('.') ? fileName.split('.').pop()?.toUpperCase() : '';
      const modifiedAt = savedEntry?.modified
        ? new Date(savedEntry.modified).toLocaleString()
        : localize('com_ui_onlyoffice_saved_document_modified_unavailable');
      const safeFileName = fileName.replace(/[\r\n]/g, ' ').replace(/[\\[\]()]/g, '\\$&');
      const card = [
        `📄 [${safeFileName}](${previewUrl.toString()})`,
        `**${localize('com_ui_onlyoffice_saved_document_card_title')}**`,
        `- ${localize('com_ui_onlyoffice_saved_document_type')}: ${extension || localize('com_ui_onlyoffice_saved_document_file')}`,
        `- ${localize('com_ui_onlyoffice_saved_document_modified')}: ${modifiedAt}`,
        `- ${localize('com_ui_onlyoffice_saved_document_location')}: ${markdownCodeSpan(savedPath)}`,
      ].join('\n');
      await dataService.updateMessageContent({
        conversationId: assistantConversationId,
        messageId: targetMessageId,
        index: textIndex,
        text: `${originalText.trimEnd()}\n\n${card}`,
      });
    },
    [assistantConversationId, chatIsCurrent, isFilex, localize, params, projectId, resourceId],
  );
  const validRequest = useMemo(
    () =>
      fileName.length > 0 &&
      fileName.length <= 255 &&
      (isFilex
        ? /^[1-9]\d{0,15}$/.test(projectId) &&
          filexPath.length > 0 &&
          filexPath.length <= 2048 &&
          resourceId.length > 0 &&
          resourceId.length <= 256 &&
          (!conversationId || conversationId.length <= 256)
        : fileId.length > 0 &&
          fileId.length <= 256 &&
          conversationId.length > 0 &&
          conversationId.length <= 256),
    [conversationId, fileId, fileName, filexPath, isFilex, projectId, resourceId],
  );

  if (!isAuthenticated) {
    return <AuthPending />;
  }
  if (!validRequest || !user?.id) {
    return <Navigate to="/c/new" replace />;
  }

  return (
    <main className="bg-surface-primary text-text-primary flex h-screen min-h-0 flex-col">
      <header className="border-border-light flex h-12 shrink-0 items-center justify-between border-b px-4">
        <span className="text-text-primary text-sm font-semibold tracking-widest">LEAF</span>
        <div className="flex shrink-0 items-center gap-2">
          {mode === 'view' && !(isFilex && /\.pdf$/i.test(filexPath)) && (
            <Button
              type="button"
              onClick={() => {
                setMode('edit');
              }}
              aria-label={localize('com_ui_onlyoffice_edit')}
            >
              <Pencil className="mr-2 size-4" aria-hidden="true" />
              {localize('com_ui_onlyoffice_edit')}
            </Button>
          )}
          {mode === 'edit' && isFilex && filexSaveControl && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={filexSaveControl.isSaving}
              onClick={filexSaveControl.save}
            >
              {localize('com_ui_onlyoffice_save_to_filex')}
            </Button>
          )}
        </div>
      </header>
      {mode === 'edit' && isFilexCsv && (
        <p
          className="border-border-light bg-surface-secondary text-text-secondary shrink-0 border-b px-4 py-2 text-sm"
          role="status"
        >
          {localize('com_ui_onlyoffice_csv_edit_warning')}
        </p>
      )}
      <section
        className="relative flex min-h-0 flex-1"
        aria-label={localize('com_ui_onlyoffice_workspace')}
      >
        <OnlyOfficeEditor
          key={sourceIdentity}
          requestInput={
            isFilex
              ? {
                  sourceKind: 'filex',
                  projectId,
                  path: filexPath,
                  resourceId,
                  mode,
                }
              : { sourceKind: 'attachment', fileId, conversationId, mode }
          }
          conversationId={isFilex ? `filex-${projectId}` : conversationId}
          fileName={fileName}
          mode={mode}
          onOfficeContextChange={handleOfficeContextChange}
          onOfficeTargetChange={handleOfficeTargetChange}
          onReadSelectionReady={registerSelectionReader}
          onApplyHandlerReady={handleApplyHandlerReady}
          onSaveHandlerReady={handleSaveHandlerReady}
          onFilexSaveControlReady={handleFilexSaveControlReady}
          onRecoveryReady={handleRecoveryReady}
          onRecoveryError={handleRecoveryError}
        />
        {isFilex && assistantConversationId ? (
          <OfficeChatHost
            key={`${chatIdentity}:${assistantConversationId}`}
            accountId={userId}
            groupId={projectId}
            agentId={staffBinding?.agentId ?? ''}
            conversationId={assistantConversationId}
            sourceUrl={filexSourceUrl}
            isCurrent={chatIsCurrent}
            onAccepted={(requestId) =>
              hostEventRef.current?.({
                type: 'send-result',
                conversationId: assistantConversationId,
                requestId,
                accepted: true,
              })
            }
            onFailure={(requestId) => {
              hostEventRef.current?.({
                type: 'send-result',
                conversationId: assistantConversationId,
                requestId,
                accepted: false,
              });
              hostEventRef.current?.({
                type: 'assistant-failure',
                conversationId: assistantConversationId,
                requestId,
              });
            }}
            onReply={(requestId: string, response: TMessage) => {
              const text = officeReplyText(response);
              if (text === null) {
                hostEventRef.current?.({
                  type: 'assistant-failure',
                  conversationId: assistantConversationId,
                  requestId,
                });
                return;
              }
              hostEventRef.current?.({
                type: 'assistant-reply',
                conversationId: assistantConversationId,
                messageId: response.messageId,
                parentMessageId: requestId,
                text,
                createdAt: response.createdAt,
              });
            }}
          >
            {(view) => (
              <OfficeAssistantPanel
                key={`${chatIdentity}:${assistantConversationId}`}
                conversationId={assistantConversationId}
                fileName={fileName}
                historyMessages={view.messages}
                agentAvatarUrl={agentAvatarUrl}
                context={officeContext}
                readSelection={readOfficeSelection}
                connected={view.status === 'ready'}
                connectionStatus={view.status}
                onRetryConnection={view.retry}
                target={officeTarget}
                applyReady={Boolean(applyHandler)}
                onOpenEditor={mode === 'view' ? () => setMode('edit') : undefined}
                onApply={async (command) => (applyHandler ? applyHandler(command) : false)}
                onSave={saveHandler}
                onDocumentSaved={persistSavedDocument}
                recoveryAvailable={recoveryAvailable}
                recoveryError={recoveryError}
                editorIdentity={sourceIdentity}
                receiptScope={chatKey}
                submitOffice={(request: OfficeChatRequest) => view.submit(request)}
                recoverOffice={view.recover}
                onHostEventReady={handleHostEventReady}
              />
            )}
          </OfficeChatHost>
        ) : (
          <OfficeAssistantPanel
            key={`${chatIdentity}:${assistantConversationId}`}
            conversationId={assistantConversationId}
            historyMessages={assistantHistoryMessages}
            fileName={fileName}
            agentAvatarUrl={agentAvatarUrl}
            context={officeContext}
            readSelection={readOfficeSelection}
            connected={
              !isFilex && Boolean(assistantConversationId && assistantConversationId !== 'new')
            }
            target={officeTarget}
            applyReady={Boolean(applyHandler)}
            onOpenEditor={mode === 'view' ? () => setMode('edit') : undefined}
            onApply={async (command) => (applyHandler ? applyHandler(command) : false)}
            onSave={saveHandler}
            onDocumentSaved={persistSavedDocument}
            recoveryAvailable={recoveryAvailable}
            recoveryError={recoveryError}
            editorIdentity={sourceIdentity}
            receiptScope={chatKey}
          />
        )}
      </section>
    </main>
  );
}
