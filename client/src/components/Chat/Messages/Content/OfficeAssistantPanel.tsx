import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@librechat/client';
import { ChevronDown, MessageCircle, Send } from 'lucide-react';
import { OnlyOfficeForceSaveNoChangesError } from 'librechat-data-provider';
import type { OfficeApplyCommand, OfficeSelectionTarget } from './officeAssistant';
import type { OfficeChatRequest } from '~/hooks/Chat/OfficeChatHost';
import {
  buildOfficeRequestPrompt,
  canApplyOfficeResponse,
  canApplyOfficeText,
  parseSpreadsheetResponse,
} from './officeAssistant';
import { OfficeFilexSaveUnconfirmedError } from './officeFilexSave';
import { MAX_OFFICE_CONTEXT_CHARS } from './officeAssistant';
import { useLocalize } from '~/hooks';

type OfficeMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  parentRequestId?: string;
  applyTarget?: OfficeSelectionTarget | null;
  applyStatus?: 'applying' | 'applied' | 'failed';
  saveStatus?: 'saving' | 'saved' | 'recovered' | 'failed' | 'unconfirmed' | 'no-changes';
  savedPath?: string;
  acknowledge?: () => Promise<void>;
  acknowledging?: boolean;
  acknowledgeFailed?: boolean;
};

const officeAssistantPanelOpen = new Map<string, boolean>();

function getRequestStatusKey(status: 'send-error' | 'send-timeout' | 'reply-timeout') {
  switch (status) {
    case 'send-error':
      return 'com_ui_onlyoffice_assistant_unavailable';
    case 'send-timeout':
      return 'com_ui_onlyoffice_assistant_send_timeout';
    case 'reply-timeout':
      return 'com_ui_onlyoffice_assistant_reply_timeout';
  }
}

function getSaveActionKey(saveStatus: OfficeMessage['saveStatus']) {
  if (saveStatus === 'saving') return 'com_ui_onlyoffice_assistant_saving';
  if (saveStatus === 'unconfirmed') return 'com_ui_onlyoffice_assistant_check_status';
  return 'com_ui_onlyoffice_assistant_continue';
}

interface OfficeAssistantPanelProps {
  conversationId: string;
  fileName: string;
  context: string;
  connected: boolean;
  target: OfficeSelectionTarget | null;
  applyReady: boolean;
  onApply: (command: OfficeApplyCommand) => Promise<boolean>;
  onSave?:
    | (() => Promise<
        string | { path: string; acknowledge: () => Promise<void>; recovered?: boolean } | void
      >)
    | null;
  submitOffice?: (request: OfficeChatRequest) => boolean;
  onHostEventReady?: (handler: ((payload: Record<string, unknown>) => void) | null) => void;
  recoverOffice?: (requestId: string) => Promise<'pending' | 'recovered' | 'missing' | 'error'>;
  recoveryAvailable?: boolean;
  recoveryError?: boolean;
  editorIdentity?: string;
}

export default function OfficeAssistantPanel({
  conversationId,
  fileName,
  context,
  connected,
  target,
  applyReady,
  onApply,
  onSave,
  submitOffice,
  onHostEventReady,
  recoverOffice,
  recoveryAvailable,
  recoveryError,
  editorIdentity,
}: OfficeAssistantPanelProps) {
  const localize = useLocalize();
  const panelStateKey = editorIdentity ?? `${conversationId}:${fileName}`;
  const [isOpen, setOpenState] = useState(
    () => officeAssistantPanelOpen.get(panelStateKey) ?? true,
  );
  const setIsOpen = useCallback(
    (open: boolean) => {
      officeAssistantPanelOpen.set(panelStateKey, open);
      setOpenState(open);
    },
    [panelStateKey],
  );
  useEffect(() => {
    setOpenState(officeAssistantPanelOpen.get(panelStateKey) ?? true);
  }, [panelStateKey]);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<OfficeMessage[]>([]);
  const [status, setStatus] = useState<
    'idle' | 'sending' | 'waiting' | 'checking' | 'send-error' | 'send-timeout' | 'reply-timeout'
  >('idle');
  const [recoveryStatus, setRecoveryStatus] = useState<'idle' | 'pending' | 'missing' | 'error'>(
    'idle',
  );
  const channelRef = useRef<BroadcastChannel | null>(null);
  const saveInFlightRef = useRef(false);
  const acknowledgeInFlightRef = useRef(false);
  const pendingRef = useRef<{ requestId: string; timer: number } | null>(null);
  const expectedReplyParentRef = useRef<string | null>(null);
  const replyTimerRef = useRef<number | null>(null);
  const requestTargetsRef = useRef(new Map<string, OfficeSelectionTarget | null>());
  const submitOfficeRef = useRef(submitOffice);
  submitOfficeRef.current = submitOffice;
  const usesHost = Boolean(submitOffice);

  useEffect(() => {
    requestTargetsRef.current.clear();
    setMessages((current) =>
      current.map((message) => (message.applyTarget ? { ...message, applyTarget: null } : message)),
    );
  }, [editorIdentity]);

  useEffect(() => {
    if (!recoveryAvailable) return;
    setMessages((current) =>
      current.some((message) => message.id === 'filex-recovery')
        ? current
        : [
            ...current,
            {
              id: 'filex-recovery',
              role: 'assistant',
              text: localize('com_ui_onlyoffice_assistant_recover_save'),
              applyStatus: 'applied',
            },
          ],
    );
  }, [localize, recoveryAvailable]);

  useEffect(() => {
    const handle = (payload: Record<string, unknown> | null) => {
      if (!payload || payload.conversationId !== conversationId) return;
      const pending = pendingRef.current;
      if (
        payload.type === 'send-result' &&
        typeof payload.requestId === 'string' &&
        pending !== null &&
        pending.requestId === payload.requestId
      ) {
        window.clearTimeout(pending.timer);
        pendingRef.current = null;
        setStatus(payload.accepted === true ? 'waiting' : 'send-error');
        setRecoveryStatus('idle');
        if (payload.accepted === true) {
          expectedReplyParentRef.current = pending.requestId;
          setDraft('');
          replyTimerRef.current = window.setTimeout(() => {
            replyTimerRef.current = null;
            setStatus('reply-timeout');
          }, 120_000);
        } else {
          setMessages((current) => current.filter((message) => message.id !== payload.requestId));
        }
        return;
      }
      if (
        payload.type === 'assistant-failure' &&
        typeof payload.requestId === 'string' &&
        payload.requestId === expectedReplyParentRef.current
      ) {
        if (replyTimerRef.current !== null) window.clearTimeout(replyTimerRef.current);
        replyTimerRef.current = null;
        expectedReplyParentRef.current = null;
        setStatus('send-error');
        setRecoveryStatus('idle');
        return;
      }
      if (
        payload.type === 'assistant-reply' &&
        typeof payload.messageId === 'string' &&
        typeof payload.parentMessageId === 'string' &&
        payload.parentMessageId === expectedReplyParentRef.current &&
        typeof payload.text === 'string'
      ) {
        if (replyTimerRef.current !== null) window.clearTimeout(replyTimerRef.current);
        replyTimerRef.current = null;
        expectedReplyParentRef.current = null;
        const applyTarget =
          requestTargetsRef.current.get(payload.parentMessageId as string) ?? null;
        requestTargetsRef.current.delete(payload.parentMessageId as string);
        setMessages((current) => {
          const next = current.filter((message) => message.id !== payload.messageId);
          return [
            ...next,
            {
              id: payload.messageId as string,
              role: 'assistant' as const,
              text: payload.text as string,
              parentRequestId: payload.parentMessageId as string,
              applyTarget,
            },
          ].slice(-12);
        });
        setStatus('idle');
        setRecoveryStatus('idle');
      }
    };
    onHostEventReady?.(handle);
    const channel =
      !usesHost && typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel('leaf-office-assistant-v1')
        : null;
    channelRef.current = channel;
    if (channel) channel.onmessage = (event: MessageEvent) => handle(event.data);
    return () => {
      if (pendingRef.current) window.clearTimeout(pendingRef.current.timer);
      if (replyTimerRef.current !== null) window.clearTimeout(replyTimerRef.current);
      pendingRef.current = null;
      expectedReplyParentRef.current = null;
      replyTimerRef.current = null;
      channelRef.current = null;
      onHostEventReady?.(null);
      channel?.close();
    };
  }, [conversationId, onHostEventReady, usesHost]);

  const send = useCallback(() => {
    const prompt = draft.trim();
    const channel = channelRef.current;
    if (
      !connected ||
      !prompt ||
      (!channel && !submitOfficeRef.current) ||
      pendingRef.current !== null ||
      expectedReplyParentRef.current !== null ||
      status === 'sending' ||
      status === 'waiting'
    )
      return;
    if (replyTimerRef.current !== null) window.clearTimeout(replyTimerRef.current);
    replyTimerRef.current = null;
    expectedReplyParentRef.current = null;
    const requestId = crypto.randomUUID();
    setStatus('sending');
    const timer = window.setTimeout(() => {
      if (pendingRef.current?.requestId !== requestId) return;
      setStatus('send-timeout');
    }, 8000);
    pendingRef.current = { requestId, timer };
    requestTargetsRef.current.set(requestId, target ? { ...target } : null);
    while (requestTargetsRef.current.size > 12) {
      const oldest = requestTargetsRef.current.keys().next().value;
      if (typeof oldest !== 'string') break;
      requestTargetsRef.current.delete(oldest);
    }
    const request = {
      type: 'send',
      requestId,
      conversationId,
      fileName,
      context: context.slice(0, MAX_OFFICE_CONTEXT_CHARS),
      prompt: buildOfficeRequestPrompt(prompt, target),
    };
    if (submitOfficeRef.current) {
      if (!submitOfficeRef.current(request)) {
        window.clearTimeout(timer);
        pendingRef.current = null;
        requestTargetsRef.current.delete(requestId);
        setStatus('send-error');
        return;
      }
    } else {
      channel?.postMessage(request);
    }
    setMessages((current) =>
      [
        ...current,
        {
          id: requestId,
          role: 'user' as const,
          text: prompt,
          applyTarget: target ? { ...target } : null,
        },
      ].slice(-12),
    );
  }, [connected, context, conversationId, draft, fileName, status, target]);

  const checkRequestStatus = useCallback(async () => {
    if (!recoverOffice || recoveryStatus === 'pending' || status === 'checking') return;
    const requestId = pendingRef.current?.requestId ?? expectedReplyParentRef.current;
    if (!requestId) return;
    setStatus('checking');
    setRecoveryStatus('idle');
    try {
      const result = await recoverOffice(requestId);
      if (result === 'recovered') {
        setRecoveryStatus('idle');
        setStatus('idle');
        return;
      }
      if (result === 'pending') {
        const pending = pendingRef.current;
        if (pending?.requestId === requestId) {
          window.clearTimeout(pending.timer);
          pendingRef.current = null;
          expectedReplyParentRef.current = requestId;
          setDraft('');
        }
        setStatus('waiting');
        setRecoveryStatus('pending');
        if (replyTimerRef.current === null) {
          replyTimerRef.current = window.setTimeout(() => {
            replyTimerRef.current = null;
            setStatus('reply-timeout');
          }, 120_000);
        }
        return;
      }
      setStatus('send-timeout');
      setRecoveryStatus(result);
    } catch {
      setStatus('send-timeout');
      setRecoveryStatus('error');
    }
  }, [recoverOffice, recoveryStatus, status]);

  const applyResponse = useCallback(
    async (message: OfficeMessage) => {
      if (!message.applyTarget || !canApplyOfficeResponse(message.applyTarget)) return;
      const cellValues = parseSpreadsheetResponse(message.applyTarget, message.text);
      if (
        message.applyTarget.kind === 'spreadsheet' &&
        message.applyTarget.cellCount > 1 &&
        !cellValues
      ) {
        return;
      }
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id ? { ...item, applyStatus: 'applying' } : item,
        ),
      );
      let accepted = false;
      try {
        accepted = await onApply({
          requestId: message.parentRequestId ?? message.id,
          target: message.applyTarget,
          text: message.text,
          ...(cellValues ? { cellValues } : {}),
        });
      } catch {
        accepted = false;
      }
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id ? { ...item, applyStatus: accepted ? 'applied' : 'failed' } : item,
        ),
      );
    },
    [onApply],
  );

  const saveResponse = useCallback(
    async (messageId: string) => {
      if (!onSave || saveInFlightRef.current) return;
      saveInFlightRef.current = true;
      setMessages((current) =>
        current.map((item) => (item.id === messageId ? { ...item, saveStatus: 'saving' } : item)),
      );
      try {
        const result = await onSave();
        let savedPath: string | undefined;
        let acknowledge: (() => Promise<void>) | undefined;
        if (typeof result === 'string') {
          savedPath = result;
        } else if (result && typeof result === 'object') {
          savedPath = result.path;
          acknowledge = result.acknowledge;
        }
        setMessages((current) =>
          current.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  saveStatus:
                    typeof result === 'object' && result?.recovered ? 'recovered' : 'saved',
                  ...(typeof savedPath === 'string' ? { savedPath } : {}),
                  ...(acknowledge ? { acknowledge } : {}),
                }
              : item,
          ),
        );
      } catch (error) {
        const unconfirmed =
          error instanceof Error && error.message === 'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED';
        const uncertainPath =
          error instanceof OfficeFilexSaveUnconfirmedError ? error.destination : undefined;
        let failedStatus: OfficeMessage['saveStatus'] = 'failed';
        if (unconfirmed) failedStatus = 'unconfirmed';
        if (error instanceof OnlyOfficeForceSaveNoChangesError) failedStatus = 'no-changes';
        setMessages((current) =>
          current.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  saveStatus: failedStatus,
                  ...(uncertainPath ? { savedPath: uncertainPath } : {}),
                }
              : item,
          ),
        );
      } finally {
        saveInFlightRef.current = false;
      }
    },
    [onSave],
  );

  const acknowledgeSave = useCallback(async (message: OfficeMessage) => {
    if (!message.acknowledge || acknowledgeInFlightRef.current) return;
    acknowledgeInFlightRef.current = true;
    setMessages((current) =>
      current.map((item) =>
        item.id === message.id ? { ...item, acknowledging: true, acknowledgeFailed: false } : item,
      ),
    );
    try {
      await message.acknowledge();
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? {
                ...item,
                acknowledging: false,
                acknowledge: undefined,
                ...(item.saveStatus === 'recovered' ? { saveStatus: undefined } : {}),
              }
            : item,
        ),
      );
    } catch {
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? { ...item, acknowledging: false, acknowledgeFailed: true }
            : item,
        ),
      );
    } finally {
      acknowledgeInFlightRef.current = false;
    }
  }, []);

  const renderTarget = (selection: OfficeSelectionTarget | null) => {
    if (!selection) return null;
    const textLabel =
      selection.kind !== 'spreadsheet' && selection.selectedText
        ? 'com_ui_onlyoffice_assistant_target_selection'
        : 'com_ui_onlyoffice_assistant_target_document';
    return (
      <p className="text-text-secondary mt-1 text-xs" data-testid="office-message-target">
        {selection.kind === 'spreadsheet' ? (
          <>
            {localize('com_ui_onlyoffice_assistant_target_range')}:{' '}
            <span className="text-text-primary font-medium">
              {selection.sheet}!{selection.range}
            </span>
            {selection.contextComplete === false && (
              <span role="alert">
                {' '}
                {localize('com_ui_onlyoffice_assistant_context_incomplete')}
              </span>
            )}
          </>
        ) : (
          localize(textLabel)
        )}
      </p>
    );
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed right-5 bottom-5 z-50 flex flex-col items-end gap-3">
      {isOpen && (
        <section
          aria-label={localize('com_ui_onlyoffice_assistant_title')}
          className="bg-surface-primary border-border-medium flex h-[min(32rem,70vh)] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border shadow-xl"
        >
          <header className="border-border-light flex shrink-0 items-center justify-between border-b px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-text-primary truncate text-sm font-semibold">
                {localize('com_ui_onlyoffice_assistant_title')}
              </h2>
              <p className="text-text-secondary truncate text-xs">{fileName}</p>
            </div>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={localize('com_ui_onlyoffice_assistant_minimize')}
              onClick={() => setIsOpen(false)}
            >
              <ChevronDown className="size-4" aria-hidden="true" />
            </Button>
          </header>
          <div className="flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
            {recoveryError && (
              <p role="alert">{localize('com_ui_onlyoffice_assistant_save_failed')}</p>
            )}
            {!connected && (
              <p className="text-text-secondary text-sm" role="status">
                {localize('com_ui_onlyoffice_assistant_no_chat')}
              </p>
            )}
            {messages.length === 0 && (
              <div className="text-text-secondary space-y-1 text-sm">
                <p>
                  {context
                    ? localize('com_ui_onlyoffice_assistant_context_ready')
                    : localize('com_ui_onlyoffice_assistant_context_waiting')}
                </p>
                {context && target && <div role="status">{renderTarget(target)}</div>}
              </div>
            )}
            {messages.map((message) => (
              <div
                key={message.id}
                className={
                  message.role === 'user'
                    ? 'bg-surface-secondary ml-5 rounded-lg px-3 py-2 text-sm'
                    : 'text-text-primary mr-3 text-sm break-words whitespace-pre-wrap'
                }
              >
                {message.text}
                {message.role === 'user' && renderTarget(message.applyTarget ?? null)}
                {message.role === 'assistant' &&
                  ((applyReady && canApplyOfficeResponse(message.applyTarget ?? null)) ||
                    message.id === 'filex-recovery') && (
                    <div className="mt-2 flex gap-2">
                      {message.applyStatus === 'applied' ? (
                        <div className="flex flex-col gap-1">
                          {message.saveStatus !== 'saved' && message.saveStatus !== 'recovered' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!onSave || message.saveStatus === 'saving'}
                              onClick={() => void saveResponse(message.id)}
                            >
                              {localize(getSaveActionKey(message.saveStatus))}
                            </Button>
                          )}
                          {(message.saveStatus === 'saved' ||
                            message.saveStatus === 'recovered') && (
                            <div>
                              <span role="status">
                                {localize(
                                  message.saveStatus === 'recovered'
                                    ? 'com_ui_onlyoffice_recovered_copy'
                                    : 'com_ui_onlyoffice_assistant_saved',
                                )}
                                {message.savedPath && <span> {message.savedPath}</span>}
                              </span>
                              {message.acknowledge && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={message.acknowledging}
                                  onClick={() => void acknowledgeSave(message)}
                                >
                                  {localize(
                                    message.acknowledgeFailed ? 'com_ui_retry' : 'com_ui_done',
                                  )}
                                </Button>
                              )}
                              {message.acknowledgeFailed && (
                                <span role="alert">
                                  {localize('com_ui_onlyoffice_assistant_save_failed')}
                                </span>
                              )}
                            </div>
                          )}
                          {message.saveStatus === 'unconfirmed' && (
                            <span role="alert">
                              {localize('com_ui_onlyoffice_assistant_save_unconfirmed')}
                              {message.savedPath && <span> {message.savedPath}</span>}
                            </span>
                          )}
                          {message.saveStatus === 'no-changes' && (
                            <span role="alert">
                              {localize('com_ui_onlyoffice_save_no_changes')}
                            </span>
                          )}
                          {message.saveStatus === 'failed' && (
                            <span role="alert">
                              {localize('com_ui_onlyoffice_assistant_save_failed')}
                            </span>
                          )}
                        </div>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={
                            message.applyStatus === 'applying' ||
                            !canApplyOfficeText(message.applyTarget ?? null, message.text)
                          }
                          onClick={() => void applyResponse(message)}
                        >
                          {localize(
                            message.applyStatus === 'applying'
                              ? 'com_ui_onlyoffice_assistant_applying'
                              : 'com_ui_onlyoffice_assistant_apply',
                          )}
                        </Button>
                      )}
                      {message.applyStatus === 'failed' && (
                        <span className="text-text-secondary self-center text-xs" role="alert">
                          {localize('com_ui_onlyoffice_assistant_apply_failed')}
                        </span>
                      )}
                      {message.applyTarget?.kind === 'spreadsheet' &&
                        message.applyTarget.cellCount > 1 &&
                        !canApplyOfficeText(message.applyTarget, message.text) && (
                          <span className="text-text-secondary self-center text-xs" role="status">
                            {localize('com_ui_onlyoffice_assistant_spreadsheet_format')}
                          </span>
                        )}
                    </div>
                  )}
              </div>
            ))}
          </div>
          {(status === 'send-error' || status === 'send-timeout' || status === 'reply-timeout') && (
            <p className="text-text-secondary px-3 pb-2 text-xs" role="alert">
              {localize(getRequestStatusKey(status))}
            </p>
          )}
          {recoveryStatus === 'pending' && (
            <p className="text-text-secondary px-3 pb-2 text-xs" role="status">
              {localize('com_ui_onlyoffice_assistant_recovery_pending')}
            </p>
          )}
          {(recoveryStatus === 'missing' || recoveryStatus === 'error') && (
            <p className="text-text-secondary px-3 pb-2 text-xs" role="alert">
              {localize(
                recoveryStatus === 'missing'
                  ? 'com_ui_onlyoffice_assistant_recovery_missing'
                  : 'com_ui_onlyoffice_assistant_recovery_failed',
              )}
            </p>
          )}
          {(status === 'send-timeout' || status === 'reply-timeout' || status === 'checking') &&
            recoverOffice && (
              <div className="px-3 pb-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={status === 'checking'}
                  onClick={() => void checkRequestStatus()}
                >
                  {localize(
                    status === 'checking'
                      ? 'com_ui_onlyoffice_assistant_checking_status'
                      : 'com_ui_onlyoffice_assistant_check_status',
                  )}
                </Button>
              </div>
            )}
          {(status === 'sending' || status === 'waiting' || status === 'checking') && (
            <p className="text-text-secondary px-3 pb-2 text-xs" role="status">
              {localize(
                status === 'checking'
                  ? 'com_ui_onlyoffice_assistant_checking_status'
                  : 'com_ui_onlyoffice_assistant_waiting',
              )}
            </p>
          )}
          <form
            className="border-border-light flex shrink-0 items-end gap-2 border-t p-3"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <textarea
              className="bg-surface-secondary text-text-primary min-h-16 min-w-0 flex-1 resize-y rounded-lg p-2 text-sm"
              aria-label={localize('com_ui_onlyoffice_assistant_input')}
              placeholder={localize('com_ui_onlyoffice_assistant_placeholder')}
              value={draft}
              maxLength={12_000}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            <Button
              type="submit"
              size="icon"
              aria-label={localize('com_ui_submit')}
              disabled={
                !connected ||
                !draft.trim() ||
                pendingRef.current !== null ||
                expectedReplyParentRef.current !== null ||
                status === 'sending' ||
                status === 'waiting'
              }
            >
              <Send className="size-4" aria-hidden="true" />
            </Button>
          </form>
        </section>
      )}
      {!isOpen && (
        <div className="focus-within:ring-text-primary overflow-hidden rounded-full shadow-lg focus-within:ring-2">
          <Button
            type="button"
            size="icon"
            aria-expanded={isOpen}
            aria-label={localize('com_ui_onlyoffice_assistant_title')}
            onClick={() => setIsOpen(true)}
          >
            <MessageCircle className="size-5" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>,
    document.body,
  );
}
