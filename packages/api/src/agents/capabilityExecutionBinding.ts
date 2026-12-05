import type { EventHandler } from '@librechat/agents';
import type { WorkSession } from '~/mcp/workSession';

export type CapabilityWorkSessionBinding = Pick<WorkSession, 'invoke'> & {
  readonly requestId: string;
  readonly runId: string;
  /** Opaque request-owned adapter context. Never copied into SDK payloads or model config. */
  readonly nativeInvocation?: unknown;
  /** Additional foreground tools selected and mounted by the authenticated run composer. */
  readonly managedToolNames?: ReadonlySet<string>;
};

export interface CapabilityExecutionHandlerBinding {
  enabled: boolean;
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
