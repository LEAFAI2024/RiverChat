import type { Agents } from 'librechat-data-provider';
import type { ActionApprovalScope } from './approval';
import {
  bindActionApprovalCallbacks,
  bindConsumedActionApprovals,
  resolveActionApproval,
  mergeActionApprovalHooks,
  digestActionApprovalArguments,
  whatsappActionToolNames,
  resolveActionApprovalGeneration,
} from './approval';

const toolName = 'leaf_company_whatsapp_send';
const scope: ActionApprovalScope = {
  tenantId: 'synthetic-tenant',
  userId: 'synthetic-owner',
  conversationId: 'synthetic-chat',
  runEpoch: 1000,
  assistantMessageId: 'server-response',
};
const args = {
  groupId: '764',
  accountId: 'number-account',
  chatId: 'recipient@s.whatsapp.net',
  text: 'Exact proposed text',
};
const pending = (): Agents.PendingAction => ({
  actionId: 'durable-action',
  streamId: scope.conversationId,
  conversationId: scope.conversationId,
  responseMessageId: scope.assistantMessageId,
  createdAt: 1500,
  payload: {
    type: 'tool_approval',
    action_requests: [{ tool_call_id: 'call-1', name: toolName, arguments: args }],
    review_configs: [
      { tool_call_id: 'call-1', action_name: toolName, allowed_decisions: ['approve', 'reject'] },
    ],
  },
});
const claim = () => ({
  ...scope,
  streamId: scope.conversationId,
  createdAt: scope.runEpoch,
  lastActiveAt: 2000,
  status: 'running',
  providerExecutionId: 'durable-provider-segment',
  responseMessageId: scope.assistantMessageId,
});
const input = () => ({
  ...scope,
  pendingAction: pending(),
  claimWon: true,
  providerExecutionId: 'durable-provider-segment',
  decisions: { 'call-1': { type: 'approve' as const } },
});
const lookup = (response: object, changes = {}) =>
  resolveActionApproval(response, {
    ...scope,
    toolName,
    toolCallId: 'call-1',
    arguments: args,
    ...changes,
  });
function setup() {
  const response = {};
  const recordDecision = jest.fn(async () => undefined);
  const beforeReview = jest.fn(
    async (): Promise<{ decision: 'allow' | 'deny' | 'ask' }> => ({
      decision: 'ask',
    }),
  );
  bindActionApprovalCallbacks(response, { recordDecision, beforeReview });
  return { response, recordDecision, beforeReview };
}
test('requires a consumed durable exact claim and records its actual timestamp, not current time', async () => {
  const { response, recordDecision } = setup();
  await bindConsumedActionApprovals(response, input(), async () => claim());
  expect(lookup(response)).toMatchObject({
    ...scope,
    decision: 'approve',
    recordedAt: '1970-01-01T00:00:02.000Z',
    claimReference: 'durable-provider-segment',
  });
  expect(recordDecision).toHaveBeenCalledTimes(1);
  await bindConsumedActionApprovals(response, input(), async () => claim());
  expect(recordDecision).toHaveBeenCalledTimes(1);
});
test('no response-local JSON, policy flag, or another response grants authority', () => {
  expect(() => lookup({ locals: { approved: true }, body: { approved: true } })).toThrow(
    'ACTION_APPROVAL_REQUIRED',
  );
});
test.each([
  { userId: 'other' },
  { tenantId: 'other' },
  { conversationId: 'other' },
  { runEpoch: 999 },
  { assistantMessageId: 'other' },
  { toolName: 'other' },
  { toolCallId: 'other' },
  { arguments: { ...args, chatId: 'other' } },
  { arguments: { ...args, text: 'Changed text' } },
  { arguments: { ...args, groupId: '765' } },
])(
  'does not reuse a receipt after changing its identity or approved arguments: %j',
  async (change) => {
    const { response } = setup();
    await bindConsumedActionApprovals(response, input(), async () => claim());
    expect(() => lookup(response, change)).toThrow(/ACTION_APPROVAL_(CONFLICT|REQUIRED)/);
  },
);
test.each([
  null,
  { ...claim(), tenantId: 'other' },
  { ...claim(), userId: 'other' },
  { ...claim(), streamId: 'other' },
  { ...claim(), conversationId: 'other' },
  { ...claim(), createdAt: 900 },
  { ...claim(), status: 'requires_action' },
  { ...claim(), providerExecutionId: 'other' },
  { ...claim(), lastActiveAt: undefined },
  { ...claim(), pendingActionId: 'still-pending' },
  { ...claim(), responseMessageId: 'other' },
])('cannot manufacture approval from absent, stale or foreign durable claim %j', async (stored) => {
  const { response, recordDecision } = setup();
  await expect(
    bindConsumedActionApprovals(response, input(), async () => stored),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CLAIM_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
  expect(() => lookup(response)).toThrow('ACTION_APPROVAL_CONFLICT');
});
test('records actual rejection before denying send even though the tool will not execute', async () => {
  const { response, recordDecision } = setup();
  await bindConsumedActionApprovals(
    response,
    { ...input(), decisions: { 'call-1': { type: 'reject' } } },
    async () => claim(),
  );
  expect(recordDecision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'reject' }));
  expect(() => lookup(response)).toThrow('ACTION_APPROVAL_REJECTED');
});
test.each(['edit', 'respond'] as const)('never treats a %s decision as approval', async (type) => {
  const { response, recordDecision } = setup();
  const decisions =
    type === 'edit'
      ? { 'call-1': { type, updatedInput: args } }
      : { 'call-1': { type, responseText: 'yes' } };
  await expect(
    bindConsumedActionApprovals(response, { ...input(), decisions }, async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});
test('missing recorder and callback failure never publish a grant', async () => {
  await expect(bindConsumedActionApprovals({}, input(), async () => claim())).rejects.toMatchObject(
    { code: 'ACTION_APPROVAL_RECORDER_REQUIRED' },
  );
  const response = {};
  bindActionApprovalCallbacks(response, {
    beforeReview: async () => ({}),
    recordDecision: async () => {
      throw new Error('synthetic persistence failure');
    },
  });
  await expect(bindConsumedActionApprovals(response, input(), async () => claim())).rejects.toThrow(
    'synthetic persistence failure',
  );
  expect(() => lookup(response)).toThrow('ACTION_APPROVAL_CONFLICT');
});
test('request-bound hook preserves explicit server allow/deny, otherwise asks and ignores unrelated tools', async () => {
  const { response, beforeReview } = setup();
  const existing = { hook: async () => ({ decision: 'deny' as const }) };
  const hooks = mergeActionApprovalHooks(response, [existing], scope)!;
  expect(hooks[0]).toBe(existing);
  const hook = hooks[1].hook;
  const call = {
    hook_event_name: 'PreToolUse' as const,
    runId: 'synthetic-run',
    toolName,
    toolInput: args,
    toolUseId: 'call-1',
  };
  expect(await hook(call, new AbortController().signal)).toMatchObject({
    decision: 'ask',
    allowedDecisions: ['approve', 'reject'],
  });
  beforeReview.mockResolvedValueOnce({ decision: 'allow' });
  expect(await hook(call, new AbortController().signal)).toMatchObject({ decision: 'allow' });
  beforeReview.mockResolvedValueOnce({ decision: 'deny' });
  expect(await hook(call, new AbortController().signal)).toMatchObject({ decision: 'deny' });
  expect(await hook({ ...call, toolName: 'unrelated_tool' }, new AbortController().signal)).toEqual(
    {},
  );
  expect(mergeActionApprovalHooks({}, undefined)).toBeUndefined();
});
test('changed callback authority poisons the response instead of replacing its owner', async () => {
  const { response } = setup();
  expect(() =>
    bindActionApprovalCallbacks(response, {
      beforeReview: async () => ({}),
      recordDecision: async () => undefined,
    }),
  ).toThrow('ACTION_APPROVAL_CONFLICT');
  await expect(
    bindConsumedActionApprovals(response, input(), async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
});
test('concurrent binding fails closed and cannot publish authority after a competing bind', async () => {
  const { response, recordDecision } = setup();
  let release!: (value: ReturnType<typeof claim>) => void;
  const first = bindConsumedActionApprovals(
    response,
    input(),
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await expect(
    bindConsumedActionApprovals(response, input(), async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  release(claim());
  await expect(first).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  expect(() => lookup(response)).toThrow('ACTION_APPROVAL_CONFLICT');
  expect(recordDecision).not.toHaveBeenCalled();
});
test('canonical args bind exact JSON values while object key order does not change consent', () => {
  expect(digestActionApprovalArguments(args)).toBe(
    digestActionApprovalArguments({
      text: args.text,
      chatId: args.chatId,
      accountId: args.accountId,
      groupId: args.groupId,
    }),
  );
  for (const value of [undefined, NaN, Infinity, new Date(), { bad: undefined }, new Array(1)])
    expect(() => digestActionApprovalArguments(value)).toThrow('ACTION_APPROVAL_INVALID');
});

test.each(whatsappActionToolNames)(
  'governs and binds exact native approval for %s',
  async (name) => {
    const { response } = setup();
    const action = pending();
    if (action.payload.type !== 'tool_approval')
      throw new Error('Synthetic approval fixture invalid');
    action.payload.action_requests[0].name = name;
    action.payload.review_configs[0].action_name = name;
    const hook = mergeActionApprovalHooks(response, [], scope)![0];
    expect(hook.toolNames).toContain(name);
    expect(
      await hook.hook(
        {
          hook_event_name: 'PreToolUse',
          runId: 'synthetic-run',
          toolName: name,
          toolInput: args,
          toolUseId: 'call-1',
        },
        new AbortController().signal,
      ),
    ).toMatchObject({ decision: 'ask' });
    await bindConsumedActionApprovals(response, { ...input(), pendingAction: action }, async () =>
      claim(),
    );
    expect(lookup(response, { toolName: name }).toolName).toBe(name);
  },
);

test('a losing claim, foreign decision or changed pending turn is not an approval', async () => {
  const values = [
    { ...input(), claimWon: false },
    { ...input(), pendingAction: { ...pending(), responseMessageId: 'different-response' } },
    { ...input(), decisions: { 'foreign-call': { type: 'approve' as const } } },
  ];
  for (const value of values) {
    const { response, recordDecision } = setup();
    await expect(
      bindConsumedActionApprovals(response, value, async () => claim()),
    ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
    expect(recordDecision).not.toHaveBeenCalled();
  }
});

test('exposes only the immutable server generation and rejects a conflicting rebind', () => {
  const { response } = setup();
  expect(() => resolveActionApprovalGeneration(response, scope.userId)).toThrow(
    'ACTION_APPROVAL_REQUIRED',
  );
  mergeActionApprovalHooks(response, [], scope);
  expect(resolveActionApprovalGeneration(response, scope.userId)).toEqual({
    userId: scope.userId,
    conversationId: scope.conversationId,
    assistantMessageId: scope.assistantMessageId,
    runEpoch: scope.runEpoch,
  });
  expect(Object.isFrozen(resolveActionApprovalGeneration(response, scope.userId))).toBe(true);
  expect(() => resolveActionApprovalGeneration(response, 'another-owner')).toThrow(
    'ACTION_APPROVAL_CONFLICT',
  );
  mergeActionApprovalHooks(response, [], { ...scope });
  expect(() =>
    mergeActionApprovalHooks(response, [], { ...scope, runEpoch: scope.runEpoch + 1 }),
  ).toThrow('ACTION_APPROVAL_CONFLICT');
  expect(() => resolveActionApprovalGeneration(response, scope.userId)).toThrow(
    'ACTION_APPROVAL_CONFLICT',
  );
});

test('missing generation cannot be substituted from raw body and does not affect unrelated MCP callers', () => {
  const { response } = setup();
  expect(() => mergeActionApprovalHooks(response, [])).toThrow('ACTION_APPROVAL_INVALID');
  const unrelated = { body: scope };
  expect(mergeActionApprovalHooks(unrelated, undefined, scope)).toBeUndefined();
  expect(() => resolveActionApprovalGeneration(unrelated, scope.userId)).toThrow(
    'ACTION_APPROVAL_REQUIRED',
  );
});

test('a resumed durable claim cannot replace an already bound different generation', async () => {
  const { response, recordDecision } = setup();
  mergeActionApprovalHooks(response, [], { ...scope, assistantMessageId: 'different-response' });
  await expect(
    bindConsumedActionApprovals(response, input(), async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test.each(['approve', 'reject'] as const)(
  'binds a single-tenant native %s only against a claim without a tenant',
  async (decision) => {
    const { response, recordDecision } = setup();
    const native = { ...input(), tenantId: undefined, decisions: { 'call-1': { type: decision } } };
    await bindConsumedActionApprovals(response, native, async () => ({
      ...claim(),
      tenantId: undefined,
    }));
    expect(recordDecision).toHaveBeenCalledWith(
      expect.not.objectContaining({ tenantId: expect.anything() }),
    );
    if (decision === 'approve') {
      const receipt = lookup(response, { tenantId: undefined });
      expect(receipt).not.toHaveProperty('tenantId');
    } else {
      expect(() => lookup(response, { tenantId: undefined })).toThrow('ACTION_APPROVAL_REJECTED');
    }
    expect(() => lookup(response)).toThrow('ACTION_APPROVAL_CONFLICT');
  },
);

test.each([
  [undefined, 'synthetic-tenant'],
  ['synthetic-tenant', undefined],
  ['synthetic-tenant', 'other-tenant'],
] as const)('rejects native tenant mismatch input=%s claim=%s', async (requested, stored) => {
  const { response, recordDecision } = setup();
  await expect(
    bindConsumedActionApprovals(response, { ...input(), tenantId: requested }, async () => ({
      ...claim(),
      tenantId: stored,
    })),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CLAIM_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test.each(['', ' ', ' tenant', 'tenant ', 'system', 'tenant\0bad'])(
  'rejects invalid explicit native tenant %j before recording',
  async (tenantId) => {
    const { response, recordDecision } = setup();
    await expect(
      bindConsumedActionApprovals(response, { ...input(), tenantId }, async () => ({
        ...claim(),
        tenantId,
      })),
    ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
    expect(recordDecision).not.toHaveBeenCalled();
  },
);

test('a tenant-scoped approval cannot be resolved from a single-tenant request', async () => {
  const { response } = setup();
  await bindConsumedActionApprovals(response, input(), async () => claim());
  expect(() => lookup(response, { tenantId: undefined })).toThrow('ACTION_APPROVAL_CONFLICT');
});
