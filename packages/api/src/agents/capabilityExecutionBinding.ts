import type { EventHandler } from '@librechat/agents';
import type { AgentRunExecutionPort } from './continuation';
import type { WorkSession } from '~/mcp/workSession';

export const WHATSAPP_HUB_SEND_TOOL_NAME = 'leaf_company_whatsapp_send';

export type CapabilityWorkSessionBinding = Pick<WorkSession, 'invoke'> & {
  readonly requestId: string;
  readonly runId: string;
  /** Opaque request-owned adapter context. Never copied into SDK payloads or model config. */
  readonly nativeInvocation?: unknown;
  /** Additional foreground tools selected and mounted by the authenticated run composer. */
  readonly managedToolNames?: ReadonlySet<string>;
  readonly managedEmailSend?: boolean;
};

export interface CapabilityExecutionHandlerBinding {
  enabled: boolean;
  whatsAppSendRequired?: boolean;
  workSession?: CapabilityWorkSessionBinding;
}

type HandlerBinder = (binding: CapabilityExecutionHandlerBinding) => EventHandler;

const handlerBinders = new WeakMap<object, HandlerBinder>();

export function registerCapabilityExecutionHandler(
  handler: EventHandler,
  binder: HandlerBinder,
): EventHandler {
  handlerBinders.set(handler, binder);
  return handler;
}

/** Preserve a request-scoped binder when a host wraps a tool-execution handler. */
export function wrapCapabilityExecutionHandler<T extends EventHandler>(
  handler: T,
  wrap: (delegate: T) => T,
): T {
  const wrapped = wrap(handler);
  const binder = handlerBinders.get(handler);
  if (binder) handlerBinders.set(wrapped, (binding) => wrap(binder(binding) as T));
  return wrapped;
}

export function bindCapabilityExecutionHandler(
  handler: EventHandler,
  binding: CapabilityExecutionHandlerBinding,
): EventHandler {
  const binder = handlerBinders.get(handler);
  if (!binder) throw new Error('CAPABILITY_HANDLER_BINDING_UNAVAILABLE');
  return binder(binding);
}

/** Route managed tools to the persisted work for their source, within the same trusted run. */
export function combineCapabilityExecution(
  primary: AgentRunExecutionPort | undefined,
  additional: (AgentRunExecutionPort & { managedToolNames: ReadonlySet<string> }) | undefined,
): AgentRunExecutionPort | undefined {
  if (!additional) return primary;
  if (
    primary &&
    (primary.runId !== additional.runId || primary.requestId !== additional.requestId)
  ) {
    throw new Error('CAPABILITY_BINDING_CONFLICT');
  }
  const select = (toolName: string) =>
    additional.managedToolNames.has(toolName) ? additional : primary;
  return {
    runId: additional.runId,
    requestId: additional.requestId,
    managedToolNames: additional.managedToolNames,
    managedEmailSend: primary?.managedEmailSend,
    nativeInvocation: primary?.nativeInvocation,
    async resolveEnrollment(toolName, executingAgentId, input) {
      const port = select(toolName);
      return port
        ? port.resolveEnrollment(toolName, executingAgentId, input)
        : { status: 'unchanged' };
    },
    async readReceipt(toolCallId, toolName) {
      if (!toolName) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
      return select(toolName)?.readReceipt(toolCallId) ?? null;
    },
    async invoke(input) {
      const port = select(input.toolName);
      return port ? port.invoke(input) : { ok: false, code: 'CAPABILITY_NOT_REGISTERED' };
    },
  };
}
