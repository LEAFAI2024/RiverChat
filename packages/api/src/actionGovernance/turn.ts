import { Constants } from 'librechat-data-provider';

export interface ActionTurnIdentity {
  readonly userId: string;
  readonly conversationId: string;
  readonly instructionMessageId: string;
  readonly assistantMessageId: string;
}
export type ActionTurnErrorCode =
  | 'ACTION_TURN_REQUIRED'
  | 'ACTION_TURN_INVALID'
  | 'ACTION_TURN_CONFLICT'
  | 'ACTION_TURN_OWNER_MISMATCH'
  | 'ACTION_TURN_PERSISTENCE_REQUIRED'
  | 'ACTION_TURN_PERSISTENCE_INVALID'
  | 'ACTION_TURN_PERSISTENCE_FAILED'
  | 'ACTION_TURN_PERSISTENCE_MISMATCH';
export type ActionTurnResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ActionTurnErrorCode } };
export interface ResolvedActionTurn extends ActionTurnIdentity {
  waitForPersistence: () => Promise<ActionTurnResult<ActionTurnIdentity>>;
}
interface Entry {
  identity?: Readonly<ActionTurnIdentity>;
  sourcePromise?: Promise<unknown>;
  persistence?: Promise<ActionTurnResult<unknown>>;
  failure?: ActionTurnErrorCode;
}
const turns = new WeakMap<object, Entry>();
const failure = (
  code: ActionTurnErrorCode,
): { ok: false; error: { code: ActionTurnErrorCode } } => ({
  ok: false,
  error: { code },
});
function entryFor(response: object): Entry {
  const current = turns.get(response);
  if (current) return current;
  const entry: Entry = {};
  turns.set(response, entry);
  return entry;
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function matchesSavedMessage(value: unknown, identity: ActionTurnIdentity): boolean {
  if (!record(value) || !record(value.message)) return false;
  const message = value.message;
  if (
    message.user !== identity.userId ||
    message.messageId !== identity.instructionMessageId ||
    message.conversationId !== identity.conversationId ||
    message.isCreatedByUser !== true ||
    message.error === true ||
    message.unfinished === true ||
    message.isTemporary === true
  )
    return false;
  if (value.conversation !== undefined) {
    if (
      !record(value.conversation) ||
      value.conversation.conversationId !== identity.conversationId ||
      value.conversation.user !== identity.userId
    )
      return false;
  }
  return true;
}
/** Binds only the server-normalized primary LEAF turn, never model arguments or raw body fallbacks. */
export function bindActionTurn(
  response: object,
  input: {
    userId: unknown;
    conversationId: unknown;
    instructionMessageId: unknown;
    assistantMessageId: unknown;
  },
): ActionTurnResult<ActionTurnIdentity> {
  const entry = entryFor(response);
  if (entry.failure) return failure(entry.failure);
  if (
    !validId(input.userId) ||
    !validId(input.conversationId) ||
    !validId(input.instructionMessageId) ||
    !validId(input.assistantMessageId) ||
    input.conversationId === Constants.NEW_CONVO ||
    input.instructionMessageId === Constants.NO_PARENT ||
    input.instructionMessageId === input.assistantMessageId
  ) {
    entry.failure = 'ACTION_TURN_INVALID';
    return failure(entry.failure);
  }
  const identity: ActionTurnIdentity = Object.freeze({
    userId: input.userId,
    conversationId: input.conversationId,
    instructionMessageId: input.instructionMessageId,
    assistantMessageId: input.assistantMessageId,
  });
  if (
    entry.identity &&
    (entry.identity.userId !== identity.userId ||
      entry.identity.conversationId !== identity.conversationId ||
      entry.identity.instructionMessageId !== identity.instructionMessageId ||
      entry.identity.assistantMessageId !== identity.assistantMessageId)
  ) {
    entry.failure = 'ACTION_TURN_CONFLICT';
    return failure(entry.failure);
  }
  entry.identity ??= identity;
  return { ok: true, value: entry.identity };
}
/** Observes the actual BaseClient save promise, including its empty-result failure shape. */
export function bindActionPersistence(response: object, promise: unknown): ActionTurnResult<null> {
  const entry = entryFor(response);
  if (entry.failure) return failure(entry.failure);
  // Some callbacks contain only a message or response ID; they must not erase an existing gate.
  if (promise == null) return { ok: true, value: null };
  if (!(promise instanceof Promise)) {
    entry.failure = 'ACTION_TURN_PERSISTENCE_INVALID';
    return failure(entry.failure);
  }
  if (entry.sourcePromise && entry.sourcePromise !== promise) {
    entry.failure = 'ACTION_TURN_CONFLICT';
    return failure(entry.failure);
  }
  entry.sourcePromise = promise;
  entry.persistence ??= promise.then(
    (value): ActionTurnResult<unknown> => ({ ok: true, value }),
    (): ActionTurnResult<unknown> => failure('ACTION_TURN_PERSISTENCE_FAILED'),
  );
  return { ok: true, value: null };
}
/** The gate proves persistence ordering only. Callers must still load the exact owned source from storage. */
export function resolveActionTurn(
  response: object,
  userId: string,
): ActionTurnResult<ResolvedActionTurn> {
  const entry = turns.get(response);
  if (!entry) return failure('ACTION_TURN_REQUIRED');
  if (entry.failure) return failure(entry.failure);
  const identity = entry.identity;
  if (!identity) return failure('ACTION_TURN_REQUIRED');
  if (identity.userId !== userId) return failure('ACTION_TURN_OWNER_MISMATCH');
  return {
    ok: true,
    value: Object.freeze({
      ...identity,
      waitForPersistence: async (): Promise<ActionTurnResult<ActionTurnIdentity>> => {
        if (entry.failure) return failure(entry.failure);
        if (!entry.persistence) return failure('ACTION_TURN_PERSISTENCE_REQUIRED');
        const saved = await entry.persistence;
        if (entry.failure) return failure(entry.failure);
        if (!saved.ok) return saved;
        if (!matchesSavedMessage(saved.value, identity))
          return failure('ACTION_TURN_PERSISTENCE_MISMATCH');
        return { ok: true, value: identity };
      },
    }),
  };
}
