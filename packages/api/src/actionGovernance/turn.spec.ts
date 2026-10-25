import { bindActionTurn, bindActionPersistence, resolveActionTurn } from './turn';
const identity = {
  userId: 'user-1',
  conversationId: 'conversation-1',
  instructionMessageId: 'human-1',
  assistantMessageId: 'assistant-1',
};
const persisted = () => ({
  message: {
    user: identity.userId,
    conversationId: identity.conversationId,
    messageId: identity.instructionMessageId,
    isCreatedByUser: true,
  },
  conversation: { user: identity.userId, conversationId: identity.conversationId },
});
function turn(response: object) {
  const resolved = resolveActionTurn(response, identity.userId);
  if (!resolved.ok) throw new Error(resolved.error.code);
  return resolved.value;
}
test('has no authority from a body, locals, or a different response/user', () => {
  expect(resolveActionTurn({ locals: identity, body: identity }, identity.userId)).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_REQUIRED' },
  });
  const response = {};
  bindActionTurn(response, identity);
  expect(resolveActionTurn(response, 'other-user')).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_OWNER_MISMATCH' },
  });
  expect(resolveActionTurn({}, identity.userId).ok).toBe(false);
});
test('waits on the exact delayed save before allowing a source read', async () => {
  const response = {};
  let complete!: (value: unknown) => void;
  const promise = new Promise((resolve) => {
    complete = resolve;
  });
  bindActionTurn(response, identity);
  bindActionPersistence(response, promise);
  const read = jest.fn();
  const pending = turn(response)
    .waitForPersistence()
    .then((result) => {
      if (result.ok) read(result.value);
      return result;
    });
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  complete(persisted());
  expect(await pending).toEqual({ ok: true, value: identity });
  expect(read).toHaveBeenCalledTimes(1);
});
test('supports callback before identity and repeated same identity/promise, ignoring empty callbacks', async () => {
  const response = {};
  const promise = Promise.resolve(persisted());
  bindActionPersistence(response, promise);
  bindActionPersistence(response, undefined);
  bindActionTurn(response, identity);
  bindActionTurn(response, { ...identity });
  bindActionPersistence(response, promise);
  bindActionPersistence(response, null);
  expect(await turn(response).waitForPersistence()).toEqual({ ok: true, value: identity });
});
test('missing save is a failure rather than assumed persistence', async () => {
  const response = {};
  bindActionTurn(response, identity);
  expect(await turn(response).waitForPersistence()).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_PERSISTENCE_REQUIRED' },
  });
});
test('captures a rejected save without returning exception content', async () => {
  const response = {};
  bindActionPersistence(response, Promise.reject(new Error('sensitive submitted content')));
  bindActionTurn(response, identity);
  expect(await turn(response).waitForPersistence()).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_PERSISTENCE_FAILED' },
  });
});
test.each([
  {},
  null,
  { message: null },
  { message: { ...persisted().message, messageId: 'wrong' } },
  { message: { ...persisted().message, conversationId: 'other-conversation' } },
  { message: { ...persisted().message, user: 'other-user' } },
  { message: { ...persisted().message, isCreatedByUser: false } },
  { message: { ...persisted().message, error: true } },
  { message: { ...persisted().message, unfinished: true } },
  { message: { ...persisted().message, isTemporary: true } },
  { ...persisted(), conversation: { user: 'other-user', conversationId: identity.conversationId } },
  { ...persisted(), conversation: { user: identity.userId, conversationId: 'other-conversation' } },
])('rejects missing, substituted, nonhuman, or incomplete save result %#', async (value) => {
  const response = {};
  bindActionTurn(response, identity);
  bindActionPersistence(response, Promise.resolve(value));
  expect(await turn(response).waitForPersistence()).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_PERSISTENCE_MISMATCH' },
  });
});
test.each([
  { ...identity, userId: '' },
  { ...identity, conversationId: 'new' },
  { ...identity, instructionMessageId: undefined },
  { ...identity, instructionMessageId: '00000000-0000-0000-0000-000000000000' },
  { ...identity, instructionMessageId: identity.assistantMessageId },
])('rejects absent/invalid instruction and assistant-self edits %#', (input) => {
  const response = {};
  expect(bindActionTurn(response, input)).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_INVALID' },
  });
  expect(bindActionTurn(response, identity).ok).toBe(false);
});
test('a different identity poisons an already resolved gate even while persistence is pending', async () => {
  const response = {};
  let complete!: (value: unknown) => void;
  bindActionTurn(response, identity);
  bindActionPersistence(
    response,
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const pending = turn(response).waitForPersistence();
  expect(bindActionTurn(response, { ...identity, assistantMessageId: 'different' }).ok).toBe(false);
  complete(persisted());
  expect(await pending).toEqual({ ok: false, error: { code: 'ACTION_TURN_CONFLICT' } });
});
test('a replacement save cannot overwrite the original gate', () => {
  const response = {};
  bindActionTurn(response, identity);
  bindActionPersistence(response, Promise.resolve(persisted()));
  expect(bindActionPersistence(response, Promise.resolve(persisted()))).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_CONFLICT' },
  });
  expect(resolveActionTurn(response, identity.userId).ok).toBe(false);
});
test('does not accept an arbitrary thenable as a database persistence promise', () => {
  const response = {};
  expect(bindActionPersistence(response, { then: () => persisted() })).toEqual({
    ok: false,
    error: { code: 'ACTION_TURN_PERSISTENCE_INVALID' },
  });
});
