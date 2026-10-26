import { actionGovernanceConfigSchema, actionPolicySchema } from 'librechat-data-provider';
import type { ActionLogItem, NativeActionSourceScope } from 'librechat-data-provider';
import type { WhatsAppActionInput } from '../leaf/whatsapp/action-tools';
import type { WhatsAppSendAudit } from '../leaf/whatsapp/sendAudit';
import type { WhatsAppExecutionDependencies } from './execution';
import {
  bindConsumedActionApprovals,
  mergeActionApprovalHooks,
  hasConsumedActionApproval,
} from './approval';
import { whatsappActionInputs } from '../leaf/whatsapp/action-tools';
import { bindActionTurn, bindActionPersistence } from './turn';
import { FoundationError } from '../leaf/foundation/types';
import { WhatsAppActionExecution } from './execution';
import { bindWhatsAppActionRequest } from './request';

const generation = {
  userId: 'owner',
  tenantId: 'tenant',
  conversationId: 'conversation',
  assistantMessageId: 'response',
  runEpoch: 1000,
};
const raw = {
  groupId: '764',
  accountId: '12345678-1234-4234-a234-123456789012',
  chatId: '123@s.whatsapp.net',
};
function setup(unscoped = false) {
  const nativeTenantId = unscoped ? undefined : generation.tenantId;
  const nativeScope: NativeActionSourceScope = unscoped
    ? { kind: 'unscoped', tenantId: null }
    : { kind: 'tenant', tenantId: generation.tenantId };
  const response = {};
  const events = new Map<string, ActionLogItem>();
  const dependencies: WhatsAppExecutionDependencies = {
    outbox: {
      get: async ({ eventId }) => events.get(eventId) ?? null,
      enqueue: async (_client, { event }) => {
        events.set(event.eventId, event);
      },
      enqueueEvents: async ({ events: incoming }) => {
        for (const event of incoming) events.set(event.eventId, event);
      },
      settleAction: jest.fn(async ({ terminal, report }) => {
        events.set(terminal.eventId, terminal);
        events.set(report.eventId, report);
        return terminal;
      }),
    },
    policies: {
      getActionPoliciesForScopes: async () => [
        actionPolicySchema.parse({
          ...actionGovernanceConfigSchema.parse({}).policyDefaults,
          scopeType: 'project',
          scopeId: '764',
          version: 1,
          updatedBy: 'admin',
          updatedAt: '2026-10-25T00:00:00.000Z',
        }),
      ],
    },
    score: jest.fn(async () => undefined),
    now: () => '2026-10-25T01:00:00.000Z',
  };
  const execution = new WhatsAppActionExecution(dependencies);
  const read = jest.fn(async (): Promise<unknown> => ({ messages: [{ text: 'x'.repeat(4000) }] }));
  const send = jest.fn(
    async (
      _input: WhatsAppActionInput,
      _requestId: string,
      _audit: WhatsAppSendAudit,
      _assertReady: () => Promise<void>,
    ) => ({
      status: 'sent',
      providerMessageId: 'actual-fake-provider-ack',
    }),
  );
  const sources = {
    resolveOwnedNativeUserInstruction: jest.fn(async () => ({
      ok: true as const,
      nativeScope,
      instruction: {
        messageId: 'human',
        text: 'Original user instruction',
        createdAt: '2026-10-25T00:00:00.000Z',
      },
    })),
  };
  const markRun = jest.fn(async () => undefined);
  const options = {
    response,
    userId: generation.userId,
    tenantId: generation.tenantId,
    nativeTenantId,
    generationTenantId: generation.tenantId,
    sources,
    execution,
    read,
    send,
    markRun,
    assertRunReady: jest.fn(async () => undefined),
    authorize: jest.fn(async () => ({
      tenantId: generation.tenantId,
      riverUserId: generation.userId,
      leafUserId: 'verified-leaf',
      sessionId: 'session',
    })),
  };
  const invoke = bindWhatsAppActionRequest(options);
  bindActionTurn(response, { ...generation, instructionMessageId: 'human' });
  bindActionPersistence(
    response,
    Promise.resolve({
      message: {
        user: generation.userId,
        conversationId: generation.conversationId,
        messageId: 'human',
        isCreatedByUser: true,
      },
    }),
  );
  const hooks = mergeActionApprovalHooks(response, [], generation)!;
  const review = async (toolName = 'leaf_company_whatsapp_messages', args = raw) => {
    const result = await hooks[0].hook(
      {
        hook_event_name: 'PreToolUse',
        toolName,
        toolUseId: 'call',
        toolInput: args,
        runId: generation.assistantMessageId,
        executingAgentId: 'agent',
      },
      new AbortController().signal,
    );
    if (!result?.updatedInput) throw new Error('Missing reviewed proposal');
    return result.updatedInput;
  };
  const approve = async (
    args: Record<string, unknown>,
    name = 'leaf_company_whatsapp_messages',
    resumedResponse: object = response,
    updatedInput?: Record<string, unknown>,
    decision: 'approve' | 'reject' = 'approve',
  ) => {
    await bindConsumedActionApprovals(
      resumedResponse,
      {
        ...generation,
        tenantId: nativeTenantId,
        generationTenantId: generation.tenantId,
        claimWon: true,
        providerExecutionId: 'claimed-segment',
        pendingAction: {
          actionId: 'native-batch',
          streamId: generation.conversationId,
          conversationId: generation.conversationId,
          responseMessageId: generation.assistantMessageId,
          createdAt: 1500,
          payload: {
            type: 'tool_approval',
            action_requests: [{ tool_call_id: 'call', name, arguments: args }],
            review_configs: [
              {
                tool_call_id: 'call',
                action_name: name,
                allowed_decisions:
                  name === 'leaf_company_whatsapp_send'
                    ? ['approve', 'reject', 'edit']
                    : ['approve', 'reject'],
              },
            ],
          },
        },
        decisions: updatedInput
          ? { call: { type: 'edit', updatedInput } }
          : { call: { type: decision } },
      },
      async () => ({
        ...generation,
        tenantId: generation.tenantId,
        streamId: generation.conversationId,
        createdAt: generation.runEpoch,
        status: 'running',
        providerExecutionId: 'claimed-segment',
        responseMessageId: generation.assistantMessageId,
        lastActiveAt: 2000,
      }),
    );
  };
  const call = {
    ...generation,
    toolCallId: 'call',
    toolName: 'leaf_company_whatsapp_messages',
    agentId: 'agent',
  };
  return {
    options,
    dependencies,
    events,
    execution,
    invoke,
    read,
    send,
    review,
    approve,
    call,
    response,
    hooks,
  };
}
it.each([false, true])(
  'queries within permissions without CRS review, native unscoped=%s',
  async (unscoped) => {
    const { invoke, review, call, read, events, response, dependencies } = setup(unscoped);
    const args = await review();
    expect(args).toEqual(raw);
    expect(read).not.toHaveBeenCalled();
    expect(hasConsumedActionApproval(response, generation.userId)).toBe(false);
    const result = await invoke('messages', raw, call, 10000);
    expect(result).toMatchObject({ success: true, reporting: 'queued_action_log' });
    expect(dependencies.score).not.toHaveBeenCalled();
    expect(
      [...events.values()].find((event) => event.eventType === 'action_planned')?.crs,
    ).toBeUndefined();
    const completed = [...events.values()].find((event) => event.eventType === 'action_completed')!;
    expect(completed.executionEvidence!.length).toBeLessThan(2000);
    expect(JSON.parse(completed.executionEvidence!)).toMatchObject({
      resultDigest: expect.any(String),
      resultCharacters: expect.any(Number),
    });
  },
);
it.each([false, true])(
  'resumes the original persisted instruction without a fabricated new save promise; unscoped=%s',
  async (unscoped) => {
    const { options, review, approve, call, read } = setup(unscoped);
    const reviewed = await review();
    const response = {};
    const resumedInvoke = bindWhatsAppActionRequest({ ...options, response });
    mergeActionApprovalHooks(response, [], generation);
    await approve(reviewed, 'leaf_company_whatsapp_messages', response);
    expect(hasConsumedActionApproval(response, generation.userId)).toBe(true);
    await expect(resumedInvoke('messages', raw, call, 10000)).resolves.toMatchObject({
      success: true,
    });
    expect(read).toHaveBeenCalledTimes(1);
  },
);
it('does not reclassify an audit persistence outage as a failed WhatsApp read', async () => {
  const { invoke, review, approve, call, dependencies, events } = setup();
  await approve(await review());
  jest
    .mocked(dependencies.outbox.settleAction)
    .mockRejectedValueOnce(new Error('synthetic audit outage'));
  await expect(invoke('messages', raw, call, 10000)).rejects.toThrow('synthetic audit outage');
  expect([...events.values()].some((event) => event.eventType === 'action_failed')).toBe(false);
});

it.each([false, true])(
  'binds a new tool call after resume to the old source without inheriting send approval; unscoped=%s',
  async (unscoped) => {
    const state = setup(unscoped);
    const proposed = await state.review();
    const response = {};
    const invoke = bindWhatsAppActionRequest({ ...state.options, response });
    const hooks = mergeActionApprovalHooks(response, [], generation)!;
    await state.approve(proposed, 'leaf_company_whatsapp_messages', response);
    await invoke('messages', raw, state.call, 10000);
    await expect(
      invoke('messages', raw, { ...state.call, toolCallId: 'read-next' }, 10000),
    ).resolves.toMatchObject({ success: true });
    const args = { ...raw, text: 'New outgoing proposal needs separate confirmation' };
    const review = await hooks[0].hook(
      {
        hook_event_name: 'PreToolUse',
        toolName: 'leaf_company_whatsapp_send',
        toolUseId: 'send-next',
        toolInput: args,
        runId: generation.assistantMessageId,
        executingAgentId: 'agent',
      },
      new AbortController().signal,
    );
    expect(review?.decision).toBe('ask');
    await expect(
      invoke(
        'send',
        whatsappActionInputs.send.parse(review?.updatedInput),
        { ...state.call, toolCallId: 'send-next', toolName: 'leaf_company_whatsapp_send' },
        10000,
      ),
    ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_REQUIRED' });
    expect(state.send).not.toHaveBeenCalled();
    const sources = [...state.events.values()].filter((event) => event.eventType === 'instruction');
    expect(sources).toHaveLength(1);
    expect(sources[0].instructionMessageId).toBe('human');
  },
);
it('does not erase a poisoned turn even when a valid native grant is present', async () => {
  const { invoke, review, approve, call, response, read } = setup();
  await approve(await review());
  bindActionTurn(response, { ...generation, instructionMessageId: 'different-human' });
  await expect(invoke('messages', raw, call, 10000)).rejects.toMatchObject({
    code: 'ACTION_TURN_CONFLICT',
  });
  expect(read).not.toHaveBeenCalled();
});
it('uses one stable server send identifier and passes a server-only fence/outcome audit', async () => {
  const { invoke, review, approve, call, send } = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Exact approved text' };
  await approve(await review(name, input), name);
  const invocation = { ...call, toolName: name };
  await invoke('send', { ...input, policyVersion: 1 }, invocation, 10000);
  await invoke('send', { ...input, policyVersion: 1 }, invocation, 10000);
  expect(send.mock.calls[0][1]).toEqual(send.mock.calls[1][1]);
  expect(send.mock.calls[0][2]).toMatchObject({
    onFence: expect.any(Function),
    onOutcome: expect.any(Function),
  });
});
it('requires a draft confirmation for unscorable sends without treating CRS as permission to execute', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Synthetic birthday draft' };
  const reviewed = await state.review(name, input);
  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(reviewed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_REQUIRED' });
  expect(state.send).not.toHaveBeenCalled();
});
it('allows a complete trusted low CRS assessment to send without a draft confirmation when Project policy permits', async () => {
  const state = setup();
  const policies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: 'tenant',
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  jest
    .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
    .mockResolvedValue(policies.map((policy) => ({ ...policy, automaticExecutionEnabled: true })));
  jest.mocked(state.dependencies.score).mockResolvedValue({
    risk: 1,
    urgency: 2,
    importance: 1,
    sensitivity: 1,
    financialLevel: 0,
    exposure: 1,
    contact: 0,
    amount: 'A0',
    delayImpact: 0,
    legalReputation: 0,
  });
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Synthetic permitted outgoing message' };
  const proposed = await state.review(name, input);
  expect(hasConsumedActionApproval(state.response, generation.userId)).toBe(false);
  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({
    providerAcceptanceOnly: true,
    finalText: input.text,
    approvalStatus: 'not_required',
    contentOrigin: 'ai_draft',
  });
  const plan = [...state.events.values()].find((event) => event.eventType === 'action_planned');
  expect(plan?.crs).toMatchObject({ score: 6, decision: 'auto_execute' });
  expect([...state.events.values()].some((event) => event.eventType === 'approval_recorded')).toBe(
    false,
  );
  expect(state.send).toHaveBeenCalledTimes(1);
});
it.each([
  ['send', 'leaf_company_whatsapp_send', false],
  ['send', 'leaf_company_whatsapp_send', true],
  ['messages', 'leaf_company_whatsapp_messages', false],
  ['messages', 'leaf_company_whatsapp_messages', true],
] as const)(
  'replays rejected %s (%s) without execution or another terminal, aborted=%s',
  async (operation, name, aborted) => {
    const state = setup();
    const input = operation === 'send' ? { ...raw, text: 'Rejected draft' } : raw;
    const proposed = await state.review(name, input);
    await state.approve(proposed, name, state.response, undefined, 'reject');
    const controller = new AbortController();
    if (aborted) controller.abort();
    const replay = await state.hooks[0].hook(
      {
        hook_event_name: 'PreToolUse',
        toolName: name,
        toolUseId: state.call.toolCallId,
        toolInput: proposed,
        runId: generation.assistantMessageId,
        executingAgentId: 'agent',
      },
      controller.signal,
    );
    expect(replay).toMatchObject({ decision: aborted ? 'deny' : 'allow' });
    if (operation === 'send' || aborted) expect(replay).not.toHaveProperty('updatedInput');
    const onDenied = state.hooks[0].onDenied;
    if (!onDenied) throw new Error('Missing denial hook');
    await onDenied(
      {
        hook_event_name: 'PermissionDenied',
        toolName: name,
        toolUseId: state.call.toolCallId,
        toolInput: proposed,
        runId: generation.assistantMessageId,
        reason: 'Human rejected the exact tool proposal',
      },
      controller.signal,
    );
    await expect(
      state.invoke(
        operation,
        whatsappActionInputs[operation].parse(proposed),
        { ...state.call, toolName: name },
        10000,
      ),
    ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_REJECTED' });
    expect(state.read).not.toHaveBeenCalled();
    expect(state.send).not.toHaveBeenCalled();
    expect(state.dependencies.outbox.settleAction).toHaveBeenCalledTimes(1);
    expect(
      [...state.events.values()].filter((event) => event.eventType === 'action_cancelled'),
    ).toEqual([expect.objectContaining({ status: 'cancelled', approvalStatus: 'rejected' })]);
    expect([...state.events.values()].some((event) => event.eventType === 'action_blocked')).toBe(
      false,
    );
    expect(
      [...state.events.values()].filter((event) => event.eventType === 'report_recorded'),
    ).toHaveLength(1);
  },
);
it('records human edits and approval before sending the exact final text, without CRS re-veto', async () => {
  const state = setup(true);
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Original AI draft' };
  const proposed = await state.review(name, input);
  const finalText = '  人類最終改稿：內容由我確認。\n保留空白與任意文字  ';
  const finalInput = whatsappActionInputs.send.parse({ ...proposed, text: finalText });
  await state.approve(proposed, name, state.response, finalInput);
  const replay = await state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: name,
      toolUseId: state.call.toolCallId,
      toolInput: proposed,
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );
  expect(replay).toMatchObject({ decision: 'allow', reason: 'HUMAN_CONFIRMED_DRAFT' });
  expect(replay).not.toHaveProperty('updatedInput');
  await expect(
    state.invoke(
      'send',
      { ...finalInput, text: 'Unapproved replacement' },
      { ...state.call, toolName: name },
      10000,
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  expect(state.send).not.toHaveBeenCalled();
  const policies = jest
    .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
    .mockRejectedValue(new Error('Synthetic changed CRS policy; must not veto human confirmation'));
  const score = jest.mocked(state.dependencies.score);
  score.mockClear();
  state.send.mockImplementationOnce(async (actual) => {
    const human = [...state.events.values()].find(
      (event) => event.eventType === 'approval_recorded',
    );
    expect(human).toMatchObject({
      actor: 'human',
      actorId: generation.userId,
      approvalStatus: 'approved',
      contentOrigin: 'human_edited_ai_draft',
      content: finalText,
    });
    expect(actual).toMatchObject({ text: finalText });
    return { status: 'sent', providerMessageId: 'actual-fake-provider-ack' };
  });
  await expect(
    state.invoke('send', finalInput, { ...state.call, toolName: name }, 10000),
  ).resolves.toMatchObject({
    providerAcceptanceOnly: true,
    finalText,
    approvalStatus: 'approved',
    contentOrigin: 'human_edited_ai_draft',
  });
  expect(policies).not.toHaveBeenCalled();
  expect(score).not.toHaveBeenCalled();
  const plan = [...state.events.values()].find((event) => event.eventType === 'action_planned')!;
  expect(JSON.parse(plan.content!).text).toBe(input.text);
});
it('a missing CRS policy requires human review and does not block the confirmed draft', async () => {
  const state = setup();
  jest.spyOn(state.dependencies.policies, 'getActionPoliciesForScopes').mockResolvedValue([]);
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Exact user-confirmed message' };
  const proposed = await state.review(name, input);
  expect(proposed.policyVersion).toBeUndefined();
  await state.approve(proposed, name);
  await expect(
    state.invoke('send', input, { ...state.call, toolName: name }, 10000),
  ).resolves.toMatchObject({ providerAcceptanceOnly: true });
  expect(state.send).toHaveBeenCalledTimes(1);
});

it('retains uncertain sender status alongside the exact confirmed text without retrying', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Approved message with uncertain provider outcome' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name);
  state.send.mockResolvedValueOnce({
    status: 'unknown',
    providerMessageId: 'synthetic-unconfirmed-provider-reference',
  });
  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({
    status: 'unknown',
    finalText: input.text,
    approvalStatus: 'approved',
  });
  expect(state.send).toHaveBeenCalledTimes(1);
});
it('preserves current account authorization even after human draft confirmation', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Confirmed text' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name);
  state.options.authorize.mockRejectedValueOnce(new FoundationError('WHATSAPP_ACTION_FORBIDDEN'));
  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_FORBIDDEN' });
  expect(state.send).not.toHaveBeenCalled();
});

it('does not reacquire SQL or request authority from the in-transaction dispatch check', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Confirmed text' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name);
  state.send.mockImplementationOnce(async (_input, _id, _audit, assertReady) => {
    const get = jest
      .spyOn(state.dependencies.outbox, 'get')
      .mockRejectedValue(new Error('Nested SQL acquisition while sender owns its connection'));
    const calls = state.options.authorize.mock.calls.length;
    try {
      await assertReady();
      expect(get).not.toHaveBeenCalled();
      expect(state.options.authorize.mock.calls).toHaveLength(calls);
      expect(state.options.assertRunReady).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
    }
    return { status: 'sent', providerMessageId: 'synthetic-ack' };
  });
  await state.invoke(
    'send',
    whatsappActionInputs.send.parse(proposed),
    { ...state.call, toolName: name },
    10000,
  );
});
