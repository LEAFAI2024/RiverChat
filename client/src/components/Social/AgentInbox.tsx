import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button, Spinner } from '@librechat/client';
import { getSDK, SdkEvent } from '@openim/wasm-client-sdk';
import { MutationKeys, PermissionBits, dataService } from 'librechat-data-provider';
import type {
  SocialHubAgentExecution,
  SocialHubAgentMessage,
  SocialHubAgentSendResult,
} from 'librechat-data-provider';
import type { MessageItem, SdkEventEnvelope } from '@openim/wasm-client-sdk';
import type { SocialAgentSendError } from './errors';
import { classifySocialAgentSendError } from './errors';
import { useListAgentsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

type Pointer = {
  schemaVersion: 2;
  hubConversationId: string;
  hubMessageId: string;
  senderTenantId: string;
  recipientTenantId: string;
  senderProjectId: string | null;
  senderProjectScope: 'project' | 'individual' | 'unscoped';
  recipientProjectId: string | null;
  recipientProjectScope: 'project' | 'individual' | 'unscoped';
  senderPrincipalId: string;
  recipientPrincipalId: string;
};

const pointerKeys = [
  'hubConversationId',
  'hubMessageId',
  'recipientPrincipalId',
  'recipientProjectId',
  'recipientProjectScope',
  'recipientTenantId',
  'schemaVersion',
  'senderPrincipalId',
  'senderProjectId',
  'senderProjectScope',
  'senderTenantId',
].sort();

function parsePointer(value: unknown): Pointer | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (
    Object.keys(item).sort().join(',') !== pointerKeys.join(',') ||
    item.schemaVersion !== 2 ||
    ![
      item.hubConversationId,
      item.hubMessageId,
      item.senderTenantId,
      item.recipientTenantId,
      item.senderPrincipalId,
      item.recipientPrincipalId,
    ].every((entry) => typeof entry === 'string' && entry.length > 0) ||
    !validScope(item.senderProjectId, item.senderProjectScope) ||
    !validScope(item.recipientProjectId, item.recipientProjectScope)
  )
    return null;
  return item as Pointer;
}

function validScope(id: unknown, scope: unknown): boolean {
  return scope === 'project'
    ? typeof id === 'string' && id.length > 0
    : ['individual', 'unscoped'].includes(String(scope)) && id === null;
}

declare global {
  interface Window {
    Go?: new () => unknown;
  }
}

let wasmRuntime: Promise<void> | undefined;
function loadWasmRuntime(): Promise<void> {
  if (window.Go) return Promise.resolve();
  if (!wasmRuntime) {
    wasmRuntime = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/assets/openim/wasm_exec.js';
      script.async = true;
      script.onload = () =>
        window.Go ? resolve() : reject(new Error('OPENIM_WASM_RUNTIME_MISSING'));
      script.onerror = () => reject(new Error('OPENIM_WASM_RUNTIME_FAILED'));
      document.head.append(script);
    });
  }
  return wasmRuntime;
}

export default function AgentInbox() {
  const localize = useLocalize();
  const agentQuery = useListAgentsQuery({ requiredPermission: PermissionBits.EDIT });
  const [agentId, setAgentId] = useState('');
  const [senderAgentId, setSenderAgentId] = useState('');
  const [recipientAgentId, setRecipientAgentId] = useState('');
  const [outboundText, setOutboundText] = useState('');
  const [outboundResult, setOutboundResult] = useState<SocialHubAgentSendResult | null>(null);
  const [outboundError, setOutboundError] = useState<SocialAgentSendError | null>(null);
  const [sendingAgentMessage, setSendingAgentMessage] = useState(false);
  const [connected, setConnected] = useState(false);
  const [pointers, setPointers] = useState<Pointer[]>([]);
  const [messages, setMessages] = useState<Record<string, SocialHubAgentMessage>>({});
  const [agentRuns, setAgentRuns] = useState<Record<string, SocialHubAgentExecution>>({});
  const [failedMessages, setFailedMessages] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState('');
  const requestedMessagesRef = useRef(new Set<string>());
  const outboundRequestRef = useRef<{
    fingerprint: string;
    requestId: string;
    requestedAt: number;
  } | null>(null);
  const sdkRef = useRef<ReturnType<typeof getSDK>>();
  const messageHandlerRef = useRef<((event: SdkEventEnvelope<MessageItem[]>) => void) | null>(null);
  const agents = useMemo(() => agentQuery.data?.data ?? [], [agentQuery.data]);
  const sessionMutation = useMutation(
    (selectedAgentId: string) => dataService.createSocialAgentOpenIMSession(selectedAgentId),
    { mutationKey: [MutationKeys.socialAgentOpenIMSession] },
  );
  const processMutation = useMutation(
    (pointer: Pointer) => dataService.processSocialAgentHubMessage(agentId, pointer),
    { mutationKey: [MutationKeys.socialAgentHubMessageProcess] },
  );
  const sendMutation = useMutation(
    (input: Parameters<typeof dataService.sendSocialAgentHubMessage>[0]) =>
      dataService.sendSocialAgentHubMessage(input),
    { mutationKey: [MutationKeys.socialAgentHubMessageSend] },
  );

  const sendAgentMessage = useCallback(async () => {
    if (
      !senderAgentId ||
      !recipientAgentId ||
      !outboundText.trim() ||
      sendingAgentMessage ||
      sendMutation.isLoading
    )
      return;
    setSendingAgentMessage(true);
    setOutboundError(null);
    setOutboundResult(null);
    try {
      const fingerprint = JSON.stringify([senderAgentId, recipientAgentId, outboundText]);
      if (outboundRequestRef.current?.fingerprint !== fingerprint) {
        outboundRequestRef.current = {
          fingerprint,
          requestId: window.crypto.randomUUID(),
          requestedAt: Date.now(),
        };
      }
      const input = {
        senderAgentId,
        recipientAgentId,
        requestId: outboundRequestRef.current.requestId,
        requestedAt: outboundRequestRef.current.requestedAt,
        text: outboundText,
      };
      for (let attempt = 0; attempt < 600; attempt++) {
        const result = await sendMutation.mutateAsync(input);
        setOutboundResult(result);
        if (result.status !== 'pending') {
          if (result.status === 'accepted' || result.status === 'failed')
            outboundRequestRef.current = null;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      setOutboundResult((current) => (current ? { ...current, status: 'unknown' } : current));
    } catch (error) {
      setOutboundError(classifySocialAgentSendError(error));
    } finally {
      setSendingAgentMessage(false);
    }
  }, [outboundText, recipientAgentId, senderAgentId, sendMutation, sendingAgentMessage]);

  const processPointer = useCallback(
    async (pointer: Pointer) => {
      const id = pointer.hubMessageId;
      let lastResult: SocialHubAgentExecution | undefined;
      for (let attempt = 0; attempt < 600; attempt++) {
        lastResult = await processMutation.mutateAsync(pointer);
        setMessages((current) => ({ ...current, [id]: lastResult!.message }));
        setAgentRuns((current) => ({ ...current, [id]: lastResult! }));
        if (lastResult.status !== 'pending') return;
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (lastResult) {
        setAgentRuns((current) => ({ ...current, [id]: { ...lastResult!, status: 'unknown' } }));
      }
    },
    [processMutation],
  );

  const acceptMessages = useCallback(
    (items: MessageItem[]) => {
      const parsed = items.flatMap((message) => {
        if (message.contentType !== 110 || !message.customElem?.data) return [];
        try {
          const pointer = parsePointer(JSON.parse(message.customElem.data));
          return pointer ? [pointer] : [];
        } catch {
          return [];
        }
      });
      if (parsed.length) {
        setPointers((current) => {
          const byId = new Map(current.map((pointer) => [pointer.hubMessageId, pointer]));
          parsed.forEach((pointer) => byId.set(pointer.hubMessageId, pointer));
          return [...byId.values()].slice(-25);
        });
        parsed.forEach((pointer) => {
          const id = pointer.hubMessageId;
          if (requestedMessagesRef.current.has(id)) return;
          requestedMessagesRef.current.add(id);
          void processPointer(pointer).catch(() => {
            setFailedMessages((current) => new Set(current).add(id));
          });
        });
      }
    },
    [processPointer],
  );

  const connect = useCallback(async () => {
    if (!agentId || sessionMutation.isLoading) return;
    setError('');
    requestedMessagesRef.current.clear();
    setFailedMessages(new Set());
    setMessages({});
    setAgentRuns({});
    setPointers([]);
    try {
      const session = await sessionMutation.mutateAsync(agentId);
      await loadWasmRuntime();
      const sdk = getSDK({
        coreWasmPath: '/assets/openim/openIM.wasm',
        sqlWasmPath: '/assets/openim/sql-wasm.wasm',
        debug: false,
      });
      sdkRef.current = sdk;
      const handleMessages = (event: SdkEventEnvelope<MessageItem[]>) => acceptMessages(event.data);
      messageHandlerRef.current = handleMessages;
      sdk.on(SdkEvent.OnRecvNewMessages, handleMessages);
      sdk.on(SdkEvent.OnRecvOfflineNewMessages, handleMessages);
      await sdk.login({
        userID: session.userID,
        token: session.token,
        platformID: 5,
        apiAddr: session.apiAddr,
        wsAddr: session.wsAddr,
        isLogStandardOutput: false,
      });
      setConnected(true);
    } catch {
      setError(localize('com_social_agent_inbox_connect_error'));
    }
  }, [acceptMessages, agentId, localize, sessionMutation]);

  const disconnect = useCallback(async () => {
    const sdk = sdkRef.current;
    const handler = messageHandlerRef.current;
    if (sdk && handler) {
      sdk.off(SdkEvent.OnRecvNewMessages, handler);
      sdk.off(SdkEvent.OnRecvOfflineNewMessages, handler);
      await sdk.logout().catch(() => undefined);
    }
    messageHandlerRef.current = null;
    sdkRef.current = undefined;
    setConnected(false);
    requestedMessagesRef.current.clear();
  }, []);

  useEffect(() => () => void disconnect(), [disconnect]);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">{localize('com_social_agent_inbox_title')}</h1>
      <p>{localize('com_social_agent_inbox_description')}</p>
      <label className="flex flex-col gap-2">
        <span>{localize('com_social_agent_inbox_agent')}</span>
        <select
          aria-label={localize('com_social_agent_inbox_agent')}
          className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
          disabled={connected}
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
        >
          <option value="">{localize('com_social_agent_inbox_choose_agent')}</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name || agent.id}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-3">
        {connected ? (
          <Button onClick={() => void disconnect()}>
            {localize('com_social_agent_inbox_disconnect')}
          </Button>
        ) : (
          <Button disabled={!agentId || sessionMutation.isLoading} onClick={() => void connect()}>
            {sessionMutation.isLoading ? <Spinner className="size-4" /> : null}
            {localize('com_social_agent_inbox_connect')}
          </Button>
        )}
        <span role="status" aria-live="polite">
          {connected ? localize('com_social_agent_inbox_connected') : ''}
        </span>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <section className="border-border-medium flex flex-col gap-3 rounded-md border p-4">
        <h2 className="text-lg font-medium">{localize('com_social_agent_inbox_send_title')}</h2>
        <label className="flex flex-col gap-2">
          <span>{localize('com_social_agent_inbox_sender')}</span>
          <select
            aria-label={localize('com_social_agent_inbox_sender')}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
            value={senderAgentId}
            onChange={(event) => setSenderAgentId(event.target.value)}
          >
            <option value="">{localize('com_social_agent_inbox_choose_agent')}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name || agent.id}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-2">
          <span>{localize('com_social_agent_inbox_recipient')}</span>
          <select
            aria-label={localize('com_social_agent_inbox_recipient')}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
            value={recipientAgentId}
            onChange={(event) => setRecipientAgentId(event.target.value)}
          >
            <option value="">{localize('com_social_agent_inbox_choose_agent')}</option>
            {agents
              .filter((agent) => agent.id !== senderAgentId)
              .map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name || agent.id}
                </option>
              ))}
          </select>
        </label>
        <label className="flex flex-col gap-2">
          <span>{localize('com_social_agent_inbox_message')}</span>
          <textarea
            aria-label={localize('com_social_agent_inbox_message')}
            className="border-border-medium bg-surface-primary text-text-primary min-h-24 rounded-md border px-3 py-2"
            maxLength={4096}
            value={outboundText}
            onChange={(event) => setOutboundText(event.target.value)}
          />
        </label>
        <Button
          disabled={
            !senderAgentId || !recipientAgentId || !outboundText.trim() || sendingAgentMessage
          }
          onClick={() => void sendAgentMessage()}
        >
          {sendingAgentMessage ? <Spinner className="size-4" /> : null}
          {localize('com_social_agent_inbox_send')}
        </Button>
        {outboundResult ? (
          <p role="status" aria-live="polite">
            {localize(`com_social_agent_inbox_send_${outboundResult.status}`)}
            {outboundResult.messageId ? ` · ${outboundResult.messageId}` : ''}
          </p>
        ) : null}
        {outboundError ? (
          <p role="alert">
            {outboundError.kind === 'http' ? (
              <>
                {localize('com_social_agent_inbox_send_http_error', {
                  status: outboundError.status,
                })}
                {outboundError.code ? ` (${outboundError.code})` : ''}
              </>
            ) : (
              localize(
                outboundError.kind === 'network'
                  ? 'com_social_agent_inbox_send_network_error'
                  : 'com_social_agent_inbox_send_error',
              )
            )}
          </p>
        ) : null}
      </section>
      <section
        aria-label={localize('com_social_agent_inbox_messages')}
        className="flex flex-col gap-2"
      >
        <h2 className="text-lg font-medium">{localize('com_social_agent_inbox_messages')}</h2>
        {pointers.length === 0 ? (
          <p>{localize('com_social_agent_inbox_empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {pointers.map((pointer) => (
              <li className="border-border-medium rounded-md border p-3" key={pointer.hubMessageId}>
                <p>{localize('com_social_agent_inbox_pointer_received')}</p>
                <code className="text-sm break-all">{pointer.hubMessageId}</code>
                {messages[pointer.hubMessageId] ? (
                  <article className="border-border-medium mt-3 border-t pt-3">
                    <p className="text-text-secondary text-sm">
                      {messages[pointer.hubMessageId].sender} ·{' '}
                      {messages[pointer.hubMessageId].kind}
                    </p>
                    <p className="mt-2 whitespace-pre-wrap">
                      {messages[pointer.hubMessageId].body}
                    </p>
                    {agentRuns[pointer.hubMessageId]?.response ? (
                      <p className="border-border-medium mt-3 border-t pt-3 whitespace-pre-wrap">
                        {agentRuns[pointer.hubMessageId].response}
                      </p>
                    ) : null}
                    {agentRuns[pointer.hubMessageId] ? (
                      <p className="text-text-secondary mt-2 text-sm" role="status">
                        {localize(
                          `com_social_agent_inbox_agent_${agentRuns[pointer.hubMessageId].status}`,
                        )}
                        {agentRuns[pointer.hubMessageId].replyStatus === 'accepted'
                          ? ` · ${localize('com_social_agent_inbox_reply_sent')}`
                          : ''}
                      </p>
                    ) : null}
                  </article>
                ) : null}
                {failedMessages.has(pointer.hubMessageId) ? (
                  <p className="text-text-secondary mt-2 text-sm" role="status">
                    {localize('com_social_agent_inbox_message_error')}
                  </p>
                ) : null}
                {!messages[pointer.hubMessageId] && !failedMessages.has(pointer.hubMessageId) ? (
                  <p className="text-text-secondary mt-2 text-sm" role="status" aria-live="polite">
                    {localize('com_social_agent_inbox_message_loading')}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
