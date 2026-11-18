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
  resolveActionApprovalForReview,
  bindActionApprovalToolCallbacks,
  bindActionApprovalDecisionRecorder,
  privateEmailSendActionToolName,
  whatsappSendActionToolName,
} from './approval';

const toolName = 'leaf_company_whatsapp_send';
const scope: ActionApprovalScope = {
  tenantId: 'synthetic-tenant',
  generationTenantId: 'synthetic-tenant',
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
  tenantId: scope.generationTenantId,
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
test('keeps Email and WhatsApp approvals separate within one batch', async () => {
  const { response, recordDecision: recordWhatsApp } = setup();
  const recordEmail = jest.fn(async () => undefined);
  bindActionApprovalDecisionRecorder(response, privateEmailSendActionToolName, recordEmail);
  const batch = input();
  const emailArgs = { to: ['synthetic@example.test'], subject: 'Synthetic', text: 'Hello' };
  if (batch.pendingAction.payload.type !== 'tool_approval') {
    throw new Error('Expected a tool approval batch');
  }
  batch.pendingAction.payload.action_requests.push({
    tool_call_id: 'email-call',
    name: privateEmailSendActionToolName,
    arguments: emailArgs,
  });
  batch.pendingAction.payload.review_configs.push({
    tool_call_id: 'email-call',
    action_name: privateEmailSendActionToolName,
    allowed_decisions: ['approve', 'reject'],
  });
  const decisions = { ...batch.decisions, 'email-call': { type: 'approve' as const } };
  await bindConsumedActionApprovals(response, { ...batch, decisions }, async () => claim());

  expect(recordWhatsApp).toHaveBeenCalledTimes(1);
  expect(recordEmail).toHaveBeenCalledTimes(1);
  expect(lookup(response)).toMatchObject({ toolName, toolCallId: 'call-1' });
  expect(
    resolveActionApproval(response, {
      ...scope,
      toolName: privateEmailSendActionToolName,
      toolCallId: 'email-call',
      arguments: emailArgs,
    }),
  ).toMatchObject({ toolName: privateEmailSendActionToolName, toolCallId: 'email-call' });
  expect(() =>
    resolveActionApproval(response, {
      ...scope,
      toolName: privateEmailSendActionToolName,
      toolCallId: 'call-1',
      arguments: emailArgs,
    }),
  ).toThrow('ACTION_APPROVAL_CONFLICT');
  expect(() =>
    resolveActionApproval(response, {
      ...scope,
      toolName,
      toolCallId: 'missing',
      arguments: args,
    }),
  ).toThrow('ACTION_APPROVAL_REQUIRED');
});

test('no response-local JSON, policy flag, or another response grants authority', () => {
  expect(() => lookup({ locals: { approved: true }, body: { approved: true } })).toThrow(
    'ACTION_APPROVAL_REQUIRED',
  );
});
test.each([
  { userId: 'other' },
  { tenantId: 'other' },
  { generationTenantId: 'other' },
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
    allowedDecisions: ['approve', 'reject', 'edit'],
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
  'binds an explicitly unscoped native and generation %s against an unscoped claim',
  async (decision) => {
    const { response, recordDecision } = setup();
    const native = {
      ...input(),
      tenantId: undefined,
      generationTenantId: undefined,
      decisions: { 'call-1': { type: decision } },
    };
    await bindConsumedActionApprovals(response, native, async () => ({
      ...claim(),
      tenantId: undefined,
    }));
    expect(recordDecision).toHaveBeenCalledWith(
      expect.not.objectContaining({ tenantId: expect.anything() }),
    );
    if (decision === 'approve') {
      const receipt = lookup(response, { tenantId: undefined, generationTenantId: undefined });
      expect(receipt).not.toHaveProperty('tenantId');
    } else {
      expect(() =>
        lookup(response, { tenantId: undefined, generationTenantId: undefined }),
      ).toThrow('ACTION_APPROVAL_REJECTED');
    }
    expect(() => lookup(response)).toThrow('ACTION_APPROVAL_CONFLICT');
  },
);

test.each([
  [undefined, 'synthetic-tenant'],
  ['synthetic-tenant', undefined],
  ['synthetic-tenant', 'other-tenant'],
] as const)(
  'rejects generation identity tenant mismatch input=%s claim=%s',
  async (requested, stored) => {
    const { response, recordDecision } = setup();
    await expect(
      bindConsumedActionApprovals(
        response,
        { ...input(), generationTenantId: requested },
        async () => ({
          ...claim(),
          tenantId: stored,
        }),
      ),
    ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CLAIM_INVALID' });
    expect(recordDecision).not.toHaveBeenCalled();
  },
);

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

const editableArgs = {
  groupId: '764',
  accountId: '7d3d17c4-0aaf-42ad-b090-9275eaad25ba',
  chatId: '60111111111@s.whatsapp.net',
  text: 'Original proposal',
  policyVersion: 2,
};
const humanText = '  Human final words: RM 100000; free-form content.\nKeep this exact spacing.  ';
function editableInput(updatedInput = { ...editableArgs, text: humanText }) {
  const action = pending();
  if (action.payload?.type !== 'tool_approval') throw new Error('SYNTHETIC_PAYLOAD_INVALID');
  action.payload.action_requests[0].arguments = editableArgs;
  action.payload.review_configs[0].allowed_decisions = ['approve', 'reject', 'edit'];
  return {
    ...input(),
    pendingAction: action,
    decisions: { 'call-1': { type: 'edit' as const, updatedInput } },
  };
}

test('human EDIT stores immutable original/final digests and preserves exact final text before execution', async () => {
  const { response, recordDecision } = setup();
  const edited = { ...editableArgs, text: humanText };
  await bindConsumedActionApprovals(response, editableInput(edited), async () => claim());
  const receipt = lookup(response, { arguments: edited });
  expect(receipt).toMatchObject({
    decision: 'edit',
    proposedArgumentsDigest: digestActionApprovalArguments(editableArgs),
    argumentsDigest: digestActionApprovalArguments(edited),
    finalArguments: edited,
    claimReference: 'durable-provider-segment',
    recordedAt: '1970-01-01T00:00:02.000Z',
  });
  expect(Object.isFrozen(receipt.finalArguments)).toBe(true);
  expect(recordDecision).toHaveBeenCalledWith(receipt);
  edited.text = 'Changed after binding';
  expect(receipt.finalArguments?.text).toBe(humanText);
  expect(() => lookup(response, { arguments: editableArgs })).toThrow('ACTION_APPROVAL_CONFLICT');
  expect(
    resolveActionApprovalForReview(response, {
      ...scope,
      toolName,
      toolCallId: 'call-1',
      arguments: editableArgs,
    }),
  ).toBe(receipt);
  expect(
    resolveActionApprovalForReview(response, {
      ...scope,
      toolName,
      toolCallId: 'call-1',
      arguments: { ...editableArgs, text: humanText },
    }),
  ).toBe(receipt);
  expect(() =>
    resolveActionApprovalForReview(response, {
      ...scope,
      toolName,
      toolCallId: 'call-1',
      arguments: { ...editableArgs, text: 'Third unapproved text' },
    }),
  ).toThrow('ACTION_APPROVAL_CONFLICT');
});

test.each([
  { accountId: '204b53f6-ae0e-4bf4-b3f4-ebfb304583af' },
  { groupId: '765' },
  { chatId: '60222222222@s.whatsapp.net' },
  { policyVersion: 3 },
])('human EDIT cannot change proposal authority scope %j', async (change) => {
  const { response, recordDecision } = setup();
  await expect(
    bindConsumedActionApprovals(
      response,
      editableInput({ ...editableArgs, text: humanText, ...change }),
      async () => claim(),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test('editing an image caption cannot replace the proposed attachment', async () => {
  const { response, recordDecision } = setup();
  const altered = {
    ...editableArgs,
    text: humanText,
    imageFileId: 'other-photo',
  };
  const request = editableInput(altered);
  request.decisions['call-1'] = Object.assign(request.decisions['call-1'], {
    photoReviewed: true,
  });
  if (request.pendingAction.payload?.type !== 'tool_approval') throw new Error('INVALID_FIXTURE');
  request.pendingAction.payload.action_requests[0].arguments = {
    ...editableArgs,
    imageFileId: 'original-photo',
  };
  await expect(
    bindConsumedActionApprovals(response, request, async () => claim()),
  ).rejects.toMatchObject({
    code: 'ACTION_APPROVAL_CONFLICT',
  });
  expect(recordDecision).not.toHaveBeenCalled();
});

test('editing a photo-only draft may change the caption but retains the same photo', async () => {
  const { response } = setup();
  const proposed = { ...editableArgs, text: '', imageFileId: 'original-photo' };
  const edited = { ...proposed, text: humanText };
  const request = editableInput(edited);
  request.decisions['call-1'] = Object.assign(request.decisions['call-1'], {
    photoReviewed: true,
  });
  if (request.pendingAction.payload?.type !== 'tool_approval') throw new Error('INVALID_FIXTURE');
  request.pendingAction.payload.action_requests[0].arguments = proposed;
  await bindConsumedActionApprovals(response, request, async () => claim());
  expect(lookup(response, { arguments: { ...proposed, text: humanText } }).finalArguments).toEqual({
    ...proposed,
    text: humanText,
  });
});

test('photo approvals require the UI review marker and strip it before binding the send', async () => {
  const first = setup();
  const proposed = { ...editableArgs, text: '', imageFileId: 'original-photo' };
  const request = input();
  if (request.pendingAction.payload?.type !== 'tool_approval') throw new Error('INVALID_FIXTURE');
  request.pendingAction.payload.action_requests[0].arguments = proposed;
  await expect(
    bindConsumedActionApprovals(first.response, request, async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(first.recordDecision).not.toHaveBeenCalled();

  const { response, recordDecision } = setup();
  const editedRequest = editableInput(proposed);
  editedRequest.decisions['call-1'] = Object.assign(editedRequest.decisions['call-1'], {
    photoReviewed: true,
  });
  if (editedRequest.pendingAction.payload?.type !== 'tool_approval')
    throw new Error('INVALID_FIXTURE');
  editedRequest.pendingAction.payload.action_requests[0].arguments = proposed;
  await bindConsumedActionApprovals(response, editedRequest, async () => claim());
  const receipt = lookup(response, { arguments: proposed });
  expect(receipt).toMatchObject({
    decision: 'edit',
    finalArguments: proposed,
    humanEditedText: false,
  });
  expect(receipt.finalArguments).not.toHaveProperty('photoReviewed');
  expect(recordDecision).toHaveBeenCalledWith(receipt);
});

test('photo approval marker must be the exact boolean true', async () => {
  const { response, recordDecision } = setup();
  const proposed = { ...editableArgs, imageFileId: 'original-photo' };
  const request = editableInput(proposed);
  request.decisions['call-1'] = Object.assign(request.decisions['call-1'], {
    photoReviewed: 'true',
  });
  if (request.pendingAction.payload?.type !== 'tool_approval') throw new Error('INVALID_FIXTURE');
  request.pendingAction.payload.action_requests[0].arguments = proposed;
  await expect(
    bindConsumedActionApprovals(response, request, async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test.each([
  { label: 'empty', text: '' },
  { label: 'blank', text: ' ' },
  { label: 'NUL', text: '\0' },
  { label: 'too long', text: 'x'.repeat(65537) },
])('human EDIT still requires schema-valid text: $label', async ({ text }) => {
  const { response, recordDecision } = setup();
  await expect(
    bindConsumedActionApprovals(response, editableInput({ ...editableArgs, text }), async () =>
      claim(),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test('human EDIT cannot introduce model approval flags or any extra argument', async () => {
  const { response, recordDecision } = setup();
  const decision = {
    type: 'edit' as const,
    updatedInput: { ...editableArgs, text: humanText, humanApproved: true },
  };
  await expect(
    bindConsumedActionApprovals(
      response,
      { ...editableInput(), decisions: { 'call-1': decision } },
      async () => claim(),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test('read tools never permit EDIT even when a manufactured review config lists it', async () => {
  const { response, recordDecision } = setup();
  const call = editableInput();
  if (call.pendingAction.payload?.type !== 'tool_approval')
    throw new Error('SYNTHETIC_PAYLOAD_INVALID');
  call.pendingAction.payload.action_requests[0].name = 'leaf_company_whatsapp_messages';
  call.pendingAction.payload.review_configs[0].action_name = 'leaf_company_whatsapp_messages';
  await expect(
    bindConsumedActionApprovals(response, call, async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_INVALID' });
  expect(recordDecision).not.toHaveBeenCalled();
});

test('review lookup replays rejection without authorizing execution or accepting changed identity or arguments', async () => {
  const { response } = setup();
  await bindConsumedActionApprovals(
    response,
    { ...input(), decisions: { 'call-1': { type: 'reject' } } },
    async () => claim(),
  );
  expect(
    resolveActionApprovalForReview(response, {
      ...scope,
      toolName,
      toolCallId: 'call-1',
      arguments: args,
    }),
  ).toMatchObject({ decision: 'reject', ...scope });
  expect(() => lookup(response)).toThrow('ACTION_APPROVAL_REJECTED');
  for (const change of [
    { tenantId: undefined },
    { generationTenantId: 'other' },
    { userId: 'other' },
    { conversationId: 'other' },
    { runEpoch: 999 },
    { assistantMessageId: 'other' },
    { toolName: 'other' },
    { arguments: { ...args, text: 'Changed text' } },
  ])
    expect(() =>
      resolveActionApprovalForReview(response, {
        ...scope,
        toolName,
        toolCallId: 'call-1',
        arguments: args,
        ...change,
      }),
    ).toThrow('ACTION_APPROVAL_CONFLICT');
});

test.each(whatsappActionToolNames.filter((name) => name !== toolName))(
  'read tool %s only offers approve or reject, never EDIT',
  async (name) => {
    const { response } = setup();
    const [review] = mergeActionApprovalHooks(response, [], scope)!;
    expect(
      await review.hook(
        {
          hook_event_name: 'PreToolUse',
          runId: 'synthetic-run',
          toolName: name,
          toolInput: {},
          toolUseId: 'call-read',
        },
        new AbortController().signal,
      ),
    ).toMatchObject({ decision: 'ask', allowedDecisions: ['approve', 'reject'] });
  },
);

test('native Email approval routes its exact receipt to the Email recorder without changing WhatsApp', async () => {
  const { response, recordDecision: recordWhatsApp } = setup();
  const recordEmailDecision = jest.fn(async () => undefined);
  const beforeReview = jest.fn(async () => ({ decision: 'ask' as const }));
  bindActionApprovalToolCallbacks(response, [privateEmailSendActionToolName], {
    recordDecision: recordEmailDecision,
    beforeReview,
    allowedDecisions: ['approve', 'reject'],
    crsGateToolNames: [privateEmailSendActionToolName],
  });
  const emailArgs = { operationId: 'synthetic-email-intent', revision: 2 };
  const emailRequest: Parameters<typeof bindConsumedActionApprovals>[1] = input();
  if (emailRequest.pendingAction.payload?.type !== 'tool_approval')
    throw new Error('SYNTHETIC_PAYLOAD_INVALID');
  emailRequest.pendingAction.payload.action_requests[0] = {
    tool_call_id: 'email-call',
    name: privateEmailSendActionToolName,
    arguments: emailArgs,
  };
  emailRequest.pendingAction.payload.review_configs[0] = {
    tool_call_id: 'email-call',
    action_name: privateEmailSendActionToolName,
    allowed_decisions: ['approve', 'reject'],
  };
  emailRequest.decisions = { 'email-call': { type: 'approve' } };

  const [review] = mergeActionApprovalHooks(response, [], scope)!;
  expect(review.toolNames).toContain(privateEmailSendActionToolName);
  expect(review.crsGateToolNames).toEqual([privateEmailSendActionToolName]);
  expect(review.crsGateToolNames).not.toContain(whatsappSendActionToolName);
  expect(
    await review.hook(
      {
        hook_event_name: 'PreToolUse',
        runId: 'synthetic-email-run',
        toolName: privateEmailSendActionToolName,
        toolInput: emailArgs,
        toolUseId: 'email-call',
      },
      new AbortController().signal,
    ),
  ).toMatchObject({ decision: 'ask', allowedDecisions: ['approve', 'reject'] });
  await bindConsumedActionApprovals(response, emailRequest, async () => claim());

  expect(recordEmailDecision).toHaveBeenCalledWith(
    expect.objectContaining({
      toolName: privateEmailSendActionToolName,
      toolCallId: 'email-call',
      decision: 'approve',
      proposedArgumentsDigest: digestActionApprovalArguments(emailArgs),
      argumentsDigest: digestActionApprovalArguments(emailArgs),
      ...scope,
    }),
  );
  expect(recordWhatsApp).not.toHaveBeenCalled();
  expect(beforeReview).toHaveBeenCalledTimes(1);
});

test('Email resume approval fails closed when its request-bound durable recorder is missing', async () => {
  const { response, recordDecision: recordWhatsApp } = setup();
  const emailRequest = input();
  if (emailRequest.pendingAction.payload?.type !== 'tool_approval')
    throw new Error('SYNTHETIC_PAYLOAD_INVALID');
  emailRequest.pendingAction.payload.action_requests[0].name = privateEmailSendActionToolName;
  emailRequest.pendingAction.payload.review_configs[0].action_name = privateEmailSendActionToolName;
  await expect(
    bindConsumedActionApprovals(response, emailRequest, async () => claim()),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_RECORDER_REQUIRED' });
  expect(recordWhatsApp).not.toHaveBeenCalled();
});

test('Email resume can persist its decision before the model installs review hooks', async () => {
  const { response, recordDecision: recordWhatsApp } = setup();
  const recordEmail = jest.fn(async () => undefined);
  bindActionApprovalDecisionRecorder(response, privateEmailSendActionToolName, recordEmail);
  const emailRequest = input();
  if (emailRequest.pendingAction.payload.type !== 'tool_approval')
    throw new Error('SYNTHETIC_PAYLOAD_INVALID');
  emailRequest.pendingAction.payload.action_requests[0].name = privateEmailSendActionToolName;
  emailRequest.pendingAction.payload.review_configs[0].action_name = privateEmailSendActionToolName;

  await bindConsumedActionApprovals(response, emailRequest, async () => claim());

  expect(recordEmail).toHaveBeenCalledWith(
    expect.objectContaining({ toolName: privateEmailSendActionToolName, decision: 'approve' }),
  );
  expect(recordWhatsApp).not.toHaveBeenCalled();
});
