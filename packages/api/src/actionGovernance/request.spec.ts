import { parseWhatsAppOutboundPresentation } from 'librechat-data-provider';
import { actionGovernanceConfigSchema, actionPolicySchema } from 'librechat-data-provider';
import type { ActionLogItem, NativeActionSourceScope } from 'librechat-data-provider';
import type { WhatsAppCrsScorer, WhatsAppExecutionDependencies } from './execution';
import type { CapabilityResolutionContext } from '../leaf/capabilities/catalog';
import type { WhatsAppPhotoEvidence } from '../leaf/whatsapp/photoEvidence';
import type { WhatsAppActionInput } from '../leaf/whatsapp/action-tools';
import type { WhatsAppSendAudit } from '../leaf/whatsapp/sendAudit';
import type { WhatsAppActionPhotoInput } from './request';
import {
  bindConsumedActionApprovals,
  mergeActionApprovalHooks,
  hasConsumedActionApproval,
} from './approval';
import { WhatsAppSendNotDispatchedError } from '../leaf/whatsapp/send';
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
      listRun: async () => [...events.values()],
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
    reviewMode: jest.fn(async () => 'risk_policy' as const),
    lockReviewMode: jest.fn(async () => 'risk_policy' as const),
    now: () => '2026-10-25T01:00:00.000Z',
  };
  const execution = new WhatsAppActionExecution(dependencies);
  const read = jest.fn(async (): Promise<unknown> => ({ messages: [{ text: 'x'.repeat(4000) }] }));
  const readPhoto = jest.fn(
    async (input: WhatsAppActionPhotoInput, expected?: WhatsAppPhotoEvidence) => {
      const evidence = {
        fileId: input.fileId,
        mimeType: 'image/png' as const,
        byteLength: 5,
        sha256: 'b'.repeat(64),
      };
      if (expected && JSON.stringify(expected) !== JSON.stringify(evidence))
        throw new FoundationError('WHATSAPP_PHOTO_CHANGED');
      return {
        bytes: Buffer.from('image'),
        filename: 'whatsapp-photo.png',
        evidence,
      };
    },
  );
  const send = jest.fn(
    async (
      _input: WhatsAppActionInput,
      _requestId: string,
      _audit: WhatsAppSendAudit,
      _assertReady: (context?: CapabilityResolutionContext) => Promise<void>,
      _photo?: unknown,
      _photoReplayEvidence?: WhatsAppPhotoEvidence,
      _beforeExternalDispatch?: () => Promise<void>,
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
    readPhoto,
    execution,
    scoreCrs: undefined as WhatsAppCrsScorer | undefined,
    photoSendEnabled: jest.fn(async () => true),
    isBackgroundRun: jest.fn(async () => true),
    assertCapability: jest.fn(async () => undefined),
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
  const review = async (
    toolName = 'leaf_company_whatsapp_messages',
    args: Record<string, unknown> = raw,
  ) => {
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
          ? {
              call: {
                type: 'edit',
                updatedInput,
                ...(args.imageFileId !== undefined ? { photoReviewed: true } : {}),
              },
            }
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
    readPhoto,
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
    expect(result).toMatchObject({
      success: true,
      reporting: 'queued_action_log',
    });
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

it('revalidates native authority, then consumes the Hub permit immediately before a read', async () => {
  const state = setup();
  const sequence: string[] = [];
  state.options.authorize.mockImplementation(async () => {
    sequence.push('native-authorize');
    return {
      tenantId: generation.tenantId,
      riverUserId: generation.userId,
      leafUserId: 'verified-leaf',
      sessionId: 'session',
    };
  });
  state.read.mockImplementation(async () => {
    sequence.push('provider-read');
    return { messages: [] };
  });
  const beforeExternalDispatch = jest.fn(async () => {
    sequence.push('hub-before-dispatch');
  });

  await state.invoke('messages', raw, { ...state.call, beforeExternalDispatch }, 10000);

  expect(beforeExternalDispatch).toHaveBeenCalledTimes(1);
  const hubIndex = sequence.indexOf('hub-before-dispatch');
  expect(sequence[hubIndex - 1]).toBe('native-authorize');
  expect(sequence[hubIndex + 1]).toBe('provider-read');
});

it('does not perform a WhatsApp read when the Hub permit is rejected', async () => {
  const state = setup();
  const beforeExternalDispatch = jest.fn(async () => {
    throw new FoundationError('CAPABILITY_DISPATCH_DENIED');
  });

  await expect(
    state.invoke('messages', raw, { ...state.call, beforeExternalDispatch }, 10000),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DISPATCH_DENIED' });

  expect(beforeExternalDispatch).toHaveBeenCalledTimes(1);
  expect(state.read).not.toHaveBeenCalled();
});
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
it('requires durable WorkSession evidence after the terminal outbox event', async () => {
  const { invoke, call, read, events, execution } = setup();
  read.mockResolvedValue({ messages: [{ text: 'hello' }] });
  const binding = {
    workId: 'persisted-work',
    runId: 'persisted-run',
    conversationId: generation.conversationId,
    argumentsDigest: 'a'.repeat(64),
    operationId: 'persisted-operation',
    attemptId: 'persisted-attempt',
    toolCallId: call.toolCallId,
    executingAgentId: call.agentId,
  };
  await expect(
    invoke('messages', raw, { ...call, workSession: binding }, 10000),
  ).resolves.toMatchObject({ success: true });
  const evidence = await execution.readWorkSessionEvidence(
    {
      tenantId: generation.tenantId,
      userId: generation.userId,
      conversationId: generation.conversationId,
      assistantMessageId: generation.assistantMessageId,
      runEpoch: generation.runEpoch,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      agentId: call.agentId,
    },
    [...events.values()].find((event) => event.eventType === 'action_planned')!.actionId,
    binding,
  );
  expect(evidence).toMatchObject({
    operationId: binding.operationId,
    attemptId: binding.attemptId,
    toolCallId: binding.toolCallId,
    outcomeEvidenceRef: expect.stringContaining('whatsapp-action-outbox:v2:outcome:'),
    rawEvidenceRef: expect.stringContaining('whatsapp-action-outbox:v2:raw:'),
  });
});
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
    const args = {
      ...raw,
      text: 'New outgoing proposal needs separate confirmation',
    };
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
        {
          ...state.call,
          toolCallId: 'send-next',
          toolName: 'leaf_company_whatsapp_send',
        },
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
  bindActionTurn(response, {
    ...generation,
    instructionMessageId: 'different-human',
  });
  await expect(invoke('messages', raw, call, 10000)).rejects.toMatchObject({
    code: 'ACTION_TURN_CONFLICT',
  });
  expect(read).not.toHaveBeenCalled();
});
it('binds the exact current-message photo bytes to CRS approval and the final send', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Caption', imageFileId: 'photo-id' };
  const reviewed = await state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: name,
      toolUseId: 'call',
      toolInput: input,
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );
  expect(reviewed).toMatchObject({ decision: 'ask', updatedInput: input });
  expect(state.readPhoto).toHaveBeenCalledWith(
    {
      userId: generation.userId,
      conversationId: generation.conversationId,
      instructionMessageId: 'human',
      nativeTenantId: generation.tenantId,
      fileId: 'photo-id',
      groupId: raw.groupId,
    },
    undefined,
    expect.anything(),
  );
  const planned = [...state.events.values()].find((event) => event.eventType === 'action_planned');
  expect(JSON.parse(planned!.executionEvidence!)).toMatchObject({
    photoEvidence: {
      fileId: 'photo-id',
      mimeType: 'image/png',
      byteLength: 5,
      sha256: 'b'.repeat(64),
    },
  });
  const approvedInput = reviewed!.updatedInput as WhatsAppActionInput;
  await state.approve(approvedInput, name, state.response, {
    ...approvedInput,
  });
  await state.invoke('send', approvedInput, { ...state.call, toolName: name }, 10000);
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.send.mock.calls[0][4]).toMatchObject({
    filename: 'whatsapp-photo.png',
    evidence: { fileId: 'photo-id', sha256: 'b'.repeat(64) },
    bytes: Buffer.from('image'),
  });
  expect(state.readPhoto.mock.calls.some((call) => call[1]?.sha256 === 'b'.repeat(64))).toBe(true);
});

it('passes the trusted Hub dispatch permit to the native send without persisting it', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Approved synthetic send' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name, state.response, { ...proposed });
  const beforeExternalDispatch = jest.fn(async () => undefined);

  await state.invoke(
    'send',
    whatsappActionInputs.send.parse(proposed),
    { ...state.call, toolName: name, beforeExternalDispatch },
    10000,
  );

  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.send.mock.calls[0][6]).toBe(beforeExternalDispatch);
  expect([...state.events.values()]).not.toContainEqual(
    expect.objectContaining({ beforeExternalDispatch }),
  );
});

it.each([
  ['WHATSAPP_PHOTO_CHANGED', 'action_failed', 'failed'],
  ['SOURCE_IMAGE_NOT_FOUND', 'action_failed', 'failed'],
  ['WHATSAPP_PHOTO_READ_CANCELLED', 'action_cancelled', 'cancelled'],
] as const)(
  'records the correct terminal no-send outcome when an approved photo read ends: %s',
  async (code, eventType, status) => {
    const state = setup();
    const name = 'leaf_company_whatsapp_send';
    const input = { ...raw, text: 'Caption', imageFileId: 'photo-id' };
    const proposed = await state.review(name, input);
    await state.approve(proposed, name, state.response, { ...proposed });
    state.readPhoto.mockRejectedValueOnce(new FoundationError(code));

    await expect(
      state.invoke(
        'send',
        whatsappActionInputs.send.parse(proposed),
        { ...state.call, toolName: name },
        10000,
      ),
    ).rejects.toMatchObject({ code });

    expect(state.send).not.toHaveBeenCalled();
    expect([...state.events.values()]).toContainEqual(
      expect.objectContaining({
        eventType,
        status,
        approvalStatus: 'approved',
        executionEvidence: code,
      }),
    );
    expect(
      [...state.events.values()].filter((event) => event.eventType === 'report_recorded'),
    ).toHaveLength(1);
  },
);

it('records cancellation when the first photo read ends before a durable plan exists', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Caption', imageFileId: 'photo-id' };
  state.readPhoto.mockRejectedValueOnce(new FoundationError('WHATSAPP_PHOTO_READ_CANCELLED'));

  await expect(
    state.hooks[0].hook(
      {
        hook_event_name: 'PreToolUse',
        toolName: name,
        toolUseId: state.call.toolCallId,
        toolInput: input,
        runId: generation.assistantMessageId,
        executingAgentId: 'agent',
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_READ_CANCELLED' });

  const terminal = [...state.events.values()].find(
    (event) => event.eventType === 'action_cancelled',
  );
  expect(terminal).toMatchObject({
    status: 'cancelled',
    executionEvidence: 'WHATSAPP_PHOTO_READ_CANCELLED',
  });
  expect(terminal).not.toHaveProperty('approvalStatus');
  expect(JSON.parse(terminal!.content!)).toMatchObject(input);
  expect([...state.events.values()]).toContainEqual(
    expect.objectContaining({
      eventType: 'instruction',
      instructionMessageId: 'human',
      content: 'Original user instruction',
    }),
  );
  expect([...state.events.values()]).toContainEqual(
    expect.objectContaining({
      eventType: 'report_recorded',
      reportedOutcome: 'cancelled',
    }),
  );
});

it('does not dispatch again under an action ID that already ended in a pre-dispatch failure', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const proposed = await state.review(name, {
    ...raw,
    text: 'Caption',
    imageFileId: 'photo-id',
  });
  await state.approve(proposed, name, state.response, { ...proposed });
  state.send.mockRejectedValueOnce(
    new WhatsAppSendNotDispatchedError('WHATSAPP_PHOTO_UPLOAD_FAILED'),
  );
  const input = whatsappActionInputs.send.parse(proposed);
  const invocation = { ...state.call, toolName: name };

  await expect(state.invoke('send', input, invocation, 10000)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_UPLOAD_FAILED',
  });
  const photoReadsAfterFailure = state.readPhoto.mock.calls.length;
  expect([...state.events.values()]).toContainEqual(
    expect.objectContaining({ eventType: 'action_failed', status: 'failed' }),
  );

  await expect(state.invoke('send', input, invocation, 10000)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_TERMINAL',
  });
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.readPhoto).toHaveBeenCalledTimes(photoReadsAfterFailure);
});

it.each(['WHATSAPP_SEND_IN_PROGRESS'] as const)(
  'does not terminalize a shared action when a concurrent sender reports %s',
  async (code) => {
    const state = setup();
    const name = 'leaf_company_whatsapp_send';
    const proposed = await state.review(name, {
      ...raw,
      text: 'Caption',
      imageFileId: 'photo-id',
    });
    await state.approve(proposed, name, state.response, { ...proposed });
    state.send.mockRejectedValueOnce(new WhatsAppSendNotDispatchedError(code));

    await expect(
      state.invoke(
        'send',
        whatsappActionInputs.send.parse(proposed),
        { ...state.call, toolName: name },
        10000,
      ),
    ).rejects.toMatchObject({ code });

    expect(
      [...state.events.values()].some((event) =>
        ['action_failed', 'action_cancelled', 'action_unconfirmed'].includes(event.eventType),
      ),
    ).toBe(false);
  },
);

it('blocks replay of a durable action that is already in the dispatch phase', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const proposed = await state.review(name, {
    ...raw,
    text: 'Caption',
    imageFileId: 'photo-id',
  });
  await state.approve(proposed, name, state.response, { ...proposed });
  const plan = await state.execution.loadDurablePlan({
    ...state.call,
    toolName: name,
    nativeTenantId: generation.tenantId,
    generationTenantId: generation.tenantId,
  });
  await state.execution.startRead(plan, 'approved');
  const photoReadsAfterStart = state.readPhoto.mock.calls.length;

  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_IN_PROGRESS' });

  expect(state.readPhoto).toHaveBeenCalledTimes(photoReadsAfterStart);
  expect(state.send).not.toHaveBeenCalled();
});

it('replays a completed send when a late success follows an earlier unconfirmed event', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const proposed = await state.review(name, {
    ...raw,
    text: 'Caption',
    imageFileId: 'photo-id',
  });
  await state.approve(proposed, name, state.response, { ...proposed });
  const plan = await state.execution.loadDurablePlan({
    ...state.call,
    toolName: name,
    nativeTenantId: generation.tenantId,
    generationTenantId: generation.tenantId,
  });
  await state.execution.recordTerminal(
    plan,
    'unconfirmed',
    'Send outcome was unresolved',
    'approved',
  );
  await state.execution.recordTerminal(
    plan,
    'completed',
    'Provider later confirmed success',
    'approved',
  );
  const policies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: generation.tenantId,
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  jest
    .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
    .mockResolvedValue(policies.map((policy) => ({ ...policy, version: policy.version + 1 })));
  const photoReadsBeforeReplay = state.readPhoto.mock.calls.length;
  state.readPhoto.mockRejectedValueOnce(new FoundationError('SOURCE_IMAGE_NOT_FOUND'));

  const result = await state.invoke(
    'send',
    whatsappActionInputs.send.parse(proposed),
    { ...state.call, toolName: name },
    10000,
  );

  expect(result).toMatchObject({ status: 'sent', actionId: plan.actionId });
  expect(state.readPhoto).toHaveBeenCalledTimes(photoReadsBeforeReplay);
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.send.mock.calls[0][4]).toBeUndefined();
  expect(state.send.mock.calls[0][5]).toMatchObject({
    fileId: 'photo-id',
    mimeType: 'image/png',
    byteLength: 5,
    sha256: 'b'.repeat(64),
  });
});

it('replays a rejected photo approval without reopening an attachment that has expired', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Rejected photo', imageFileId: 'photo-id' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name, state.response, undefined, 'reject');
  const photoReadsAfterRejection = state.readPhoto.mock.calls.length;
  state.readPhoto.mockRejectedValueOnce(new FoundationError('SOURCE_IMAGE_NOT_FOUND'));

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

  expect(replay).toMatchObject({
    decision: 'allow',
    reason: 'HUMAN_CONFIRMED_DRAFT',
  });
  expect(state.readPhoto).toHaveBeenCalledTimes(photoReadsAfterRejection);
  expect(state.send).not.toHaveBeenCalled();
  expect([...state.events.values()]).not.toContainEqual(
    expect.objectContaining({ eventType: 'action_failed' }),
  );
});

it('blocks photo proposals before reading or persisting them while the rollout gate is disabled', async () => {
  const state = setup();
  state.options.photoSendEnabled.mockResolvedValue(false);
  const result = state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: 'leaf_company_whatsapp_send',
      toolUseId: 'call',
      toolInput: { ...raw, text: 'Caption', imageFileId: 'photo-id' },
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );
  await expect(result).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_SEND_DISABLED',
  });
  expect(state.readPhoto).not.toHaveBeenCalled();
  expect([...state.events.values()].some((event) => event.eventType === 'action_planned')).toBe(
    false,
  );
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
  const link =
    '/whatsapp?accountId=12345678-1234-4234-a234-123456789012&chatId=123%40s.whatsapp.net&source=chat';
  const resolveOutboundLink = jest.fn(async () => link);
  Object.assign(state.options, { resolveOutboundLink });
  const policies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: 'tenant',
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  jest.spyOn(state.dependencies.policies, 'getActionPoliciesForScopes').mockResolvedValue(policies);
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
    outbound: {
      status: 'sent',
      scoreAvailability: 'available',
      thresholdAvailability: 'available',
      linkAvailability: 'available',
      sentLink: link,
      assessment: {
        score: 6,
        threshold: policies[0].humanReviewThreshold,
        decision: 'auto_execute',
        reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
      },
    },
  });
  expect(resolveOutboundLink).toHaveBeenLastCalledWith(
    expect.objectContaining({ accountId: raw.accountId, chatId: raw.chatId }),
    'sent',
    'actual-fake-provider-ack',
  );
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
    ).toEqual([
      expect.objectContaining({
        status: 'cancelled',
        approvalStatus: 'rejected',
      }),
    ]);
    expect([...state.events.values()].some((event) => event.eventType === 'action_blocked')).toBe(
      false,
    );
    expect(
      [...state.events.values()].filter((event) => event.eventType === 'report_recorded'),
    ).toHaveLength(1);
  },
);

it('uses the request-scoped general CRS scorer for outgoing WhatsApp content', async () => {
  const state = setup();
  const policies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: 'tenant',
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  jest.spyOn(state.dependencies.policies, 'getActionPoliciesForScopes').mockResolvedValue(policies);
  const scoreCrs = jest.fn(async (_input: Readonly<Record<string, unknown>>) => ({
    factors: {
      risk: 1,
      urgency: 2,
      importance: 1,
      sensitivity: 1,
      financialLevel: 0,
      exposure: 1,
      contact: 0,
      amount: 'A0' as const,
      delayImpact: 0,
      legalReputation: 0,
    },
  }));
  state.options.scoreCrs = scoreCrs;
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'The repair is complete. Thank you for following up.' };
  const reviewed = await state.review(name, input);

  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(reviewed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({ status: 'sent', approvalStatus: 'not_required' });
  expect(scoreCrs).toHaveBeenCalledTimes(1);
  expect(scoreCrs.mock.calls[0][0]).toMatchObject({ text: input.text });
  expect(state.send).toHaveBeenCalledTimes(1);
});
it('uses CRS for an explicitly requested low-risk send and sends below threshold', async () => {
  const state = setup();
  state.options.isBackgroundRun.mockResolvedValue(false);
  const scoreCrs = jest.fn(async () => ({
    factors: {
      risk: 0,
      urgency: 0,
      importance: 0,
      sensitivity: 0,
      financialLevel: 0,
      exposure: 0,
      contact: 0,
      amount: 'A0' as const,
      delayImpact: 0,
      legalReputation: 0,
    },
  }));
  state.options.scoreCrs = scoreCrs;
  const getPolicies = jest.spyOn(state.dependencies.policies, 'getActionPoliciesForScopes');
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'The repair is complete. Thank you.' };
  const reviewed = await state.review(name, input);

  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(reviewed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({ status: 'sent', approvalStatus: 'not_required' });

  const planned = [...state.events.values()].find((event) => event.eventType === 'action_planned');
  expect(scoreCrs).toHaveBeenCalledTimes(1);
  expect(getPolicies).toHaveBeenCalled();
  expect(state.dependencies.reviewMode).toHaveBeenCalled();
  expect(planned?.crs).toMatchObject({
    score: 0,
    threshold: 16,
    reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
  });
  expect(JSON.parse(planned!.executionEvidence!)).toMatchObject({ directUserAuthorization: true });
  expect(state.send).toHaveBeenCalledTimes(1);
});
it('requires approval for an explicitly requested WhatsApp message above the CRS threshold', async () => {
  const state = setup();
  state.options.isBackgroundRun.mockResolvedValue(false);
  const scoreCrs = jest.fn(async () => ({
    factors: {
      risk: 1,
      urgency: 4,
      importance: 4,
      sensitivity: 4,
      financialLevel: 0,
      exposure: 4,
      contact: 0,
      amount: 'A0' as const,
      delayImpact: 0,
      legalReputation: 0,
    },
  }));
  state.options.scoreCrs = scoreCrs;
  const name = 'leaf_company_whatsapp_send';
  const result = await state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: name,
      toolUseId: state.call.toolCallId,
      toolInput: { ...raw, text: 'Please send this exact message.' },
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );
  const planned = [...state.events.values()].find((event) => event.eventType === 'action_planned');

  expect(scoreCrs).toHaveBeenCalledTimes(1);
  expect(result?.decision).toBe('ask');
  expect(parseWhatsAppOutboundPresentation(result?.reason)?.assessment).toMatchObject({
    score: 17,
    threshold: 16,
    reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
  });
  expect(planned?.approvalStatus).toBe('awaiting');
  expect(planned?.crs).toMatchObject({ score: 17, threshold: 16 });
  expect(state.send).not.toHaveBeenCalled();
});
it('records human edits and sends the exact confirmed text without rescoring or policy rechecks', async () => {
  const state = setup(true);
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Original AI draft' };
  const proposed = await state.review(name, input);
  const finalText = '  人類最終改稿：內容由我確認。\n保留空白與任意文字  ';
  const finalInput = whatsappActionInputs.send.parse({
    ...proposed,
    text: finalText,
  });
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
  expect(replay).toMatchObject({
    decision: 'allow',
    reason: 'HUMAN_CONFIRMED_DRAFT',
  });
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
  const currentPolicies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: generation.tenantId,
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  const policies = jest
    .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
    .mockResolvedValue(currentPolicies);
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

it('allows a human-confirmed draft after the saved Project policy revision changes', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Previously approved draft' };
  const proposed = await state.review(name, input);
  await state.approve(proposed, name);
  const policies = await state.dependencies.policies.getActionPoliciesForScopes({
    tenantId: generation.tenantId,
    scopes: [{ scopeType: 'project', scopeId: '764' }],
  });
  jest
    .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
    .mockResolvedValue(policies.map((policy) => ({ ...policy, version: policy.version + 1 })));
  const score = jest.mocked(state.dependencies.score);
  score.mockClear();
  state.send.mockImplementationOnce(async (_input, _requestId, _audit, assertReady) => {
    await assertReady({
      authorize: async () => ({
        tenantId: generation.tenantId,
        riverUserId: generation.userId,
        leafUserId: 'verified-leaf',
        sessionId: 'session',
      }),
    });
    return { status: 'sent', providerMessageId: 'actual-fake-provider-ack' };
  });

  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({ providerAcceptanceOnly: true });

  expect(state.send).toHaveBeenCalledTimes(1);
  expect(score).not.toHaveBeenCalled();
  expect([...state.events.values()]).not.toContainEqual(
    expect.objectContaining({ eventType: 'action_blocked', status: 'blocked' }),
  );
});

it('shows the missing CRS score, saved Project threshold and unavailable link in approval', async () => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const result = await state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: name,
      toolUseId: state.call.toolCallId,
      toolInput: { ...raw, text: 'Synthetic pending draft' },
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );

  expect(result?.decision).toBe('ask');
  expect(parseWhatsAppOutboundPresentation(result?.reason)).toMatchObject({
    status: 'awaiting_approval',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'available',
    linkAvailability: 'unavailable',
    assessment: {
      decision: 'unscorable',
      reasonCode: 'CRS_SCORE_REQUIRED',
      threshold: 16,
    },
  });
  expect(state.send).not.toHaveBeenCalled();
});

it.each([
  { risk: 1, decision: 'allow', reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED' },
  { risk: 17, decision: 'ask', reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD' },
])(
  'uses the request-scoped CRS factor scorer and saved policy for $reasonCode',
  async ({ risk, decision, reasonCode }) => {
    const state = setup();
    const getPolicies = state.dependencies.policies.getActionPoliciesForScopes;
    const policies = await getPolicies({
      tenantId: generation.tenantId,
      scopes: [{ scopeType: 'project', scopeId: raw.groupId }],
    });
    jest
      .spyOn(state.dependencies.policies, 'getActionPoliciesForScopes')
      .mockResolvedValue(policies);
    const factors = {
      risk: 1,
      urgency: risk === 17 ? 4 : 0,
      importance: risk === 17 ? 4 : 0,
      sensitivity: risk === 17 ? 4 : 0,
      financialLevel: 0,
      exposure: risk === 17 ? 4 : 0,
      contact: 0,
      amount: 'A0' as const,
      delayImpact: 0,
      legalReputation: 0,
    };
    const scoreCrs = jest.fn(async () => ({ factors }));
    state.options.scoreCrs = scoreCrs;
    const name = 'leaf_company_whatsapp_send';
    const input = { ...raw, text: 'Isolated CRS test message' };
    const result = await state.hooks[0].hook(
      {
        hook_event_name: 'PreToolUse',
        toolName: name,
        toolUseId: state.call.toolCallId,
        toolInput: input,
        runId: generation.assistantMessageId,
        executingAgentId: 'agent',
      },
      new AbortController().signal,
    );
    expect(scoreCrs).toHaveBeenCalledTimes(1);
    expect(result?.decision).toBe(decision);
    const planned = [...state.events.values()].find(
      ({ eventType }) => eventType === 'action_planned',
    );
    expect(planned?.crs).toMatchObject({
      score: risk,
      threshold: 16,
      reasonCode,
    });
    if (decision === 'ask') {
      expect(parseWhatsAppOutboundPresentation(result?.reason)?.assessment).toMatchObject({
        score: risk,
        threshold: 16,
        reasonCode,
      });
      expect(state.send).not.toHaveBeenCalled();
      return;
    }
    await expect(
      state.invoke(
        'send',
        whatsappActionInputs.send.parse(result?.updatedInput),
        { ...state.call, toolName: name },
        10000,
      ),
    ).resolves.toMatchObject({
      approvalStatus: 'not_required',
      outbound: {
        status: 'sent',
        assessment: { score: risk, threshold: 16, reasonCode },
      },
    });
    expect(state.send).toHaveBeenCalledTimes(1);
  },
);

it('shows a draft conversation link only when the exact chat is authorized', async () => {
  const state = setup();
  const link =
    '/whatsapp?accountId=12345678-1234-4234-a234-123456789012&chatId=123%40s.whatsapp.net&source=chat';
  const resolveOutboundLink = jest.fn(async () => link);
  Object.assign(state.options, { resolveOutboundLink });
  const result = await state.hooks[0].hook(
    {
      hook_event_name: 'PreToolUse',
      toolName: 'leaf_company_whatsapp_send',
      toolUseId: state.call.toolCallId,
      toolInput: { ...raw, text: 'Synthetic pending draft' },
      runId: generation.assistantMessageId,
      executingAgentId: 'agent',
    },
    new AbortController().signal,
  );
  const plan = [...state.events.values()].find((event) => event.eventType === 'action_planned');

  expect(plan).toBeDefined();
  expect(resolveOutboundLink).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: raw.groupId,
      accountId: raw.accountId,
      chatId: raw.chatId,
    }),
    'draft',
    plan!.actionId,
  );
  expect(parseWhatsAppOutboundPresentation(result?.reason)).toMatchObject({
    status: 'awaiting_approval',
    linkAvailability: 'available',
    draftLink: link,
  });
  expect(state.send).not.toHaveBeenCalled();
});

it('a missing CRS policy requires human review and does not block the confirmed draft', async () => {
  const state = setup();
  jest.spyOn(state.dependencies.policies, 'getActionPoliciesForScopes').mockResolvedValue([]);
  const scoreCrs = jest.fn();
  Object.assign(state.options, { scoreCrs });
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Exact user-confirmed message' };
  const proposed = await state.review(name, input);
  expect(proposed.policyVersion).toBeUndefined();
  await state.approve(proposed, name);
  await expect(
    state.invoke('send', input, { ...state.call, toolName: name }, 10000),
  ).resolves.toMatchObject({
    providerAcceptanceOnly: true,
    outbound: {
      scoreAvailability: 'unavailable',
      thresholdAvailability: 'unavailable',
      assessment: { decision: 'unscorable', reasonCode: 'CRS_POLICY_REQUIRED' },
    },
  });
  expect(scoreCrs).not.toHaveBeenCalled();
  expect(state.send).toHaveBeenCalledTimes(1);
});

it('keeps a reviewable draft and saved threshold when CRS scoring is unavailable', async () => {
  const state = setup();
  const scoreCrs = jest.fn().mockRejectedValue(new Error('CRS scorer unavailable'));
  Object.assign(state.options, { scoreCrs });
  const name = 'leaf_company_whatsapp_send';
  const input = { ...raw, text: 'Preserve this exact draft' };
  const proposed = await state.review(name, input);
  expect(proposed.text).toBe(input.text);
  expect(state.send).not.toHaveBeenCalled();
  await state.approve(proposed, name);
  await expect(
    state.invoke(
      'send',
      whatsappActionInputs.send.parse(proposed),
      { ...state.call, toolName: name },
      10000,
    ),
  ).resolves.toMatchObject({
    finalText: input.text,
    approvalStatus: 'approved',
    outbound: {
      scoreAvailability: 'unavailable',
      thresholdAvailability: 'available',
      assessment: {
        decision: 'unscorable',
        reasonCode: 'CRS_SCORE_UNAVAILABLE',
        threshold: 16,
      },
    },
  });
  expect(scoreCrs).toHaveBeenCalledTimes(1);
  expect(state.send).toHaveBeenCalledTimes(1);
});

it.each([
  undefined,
  new FoundationError('WHATSAPP_SEND_UNCERTAIN'),
  new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_DUPLICATE_UNCERTAIN'),
])('retains the authorized conversation link after an uncertain send (%s)', async (error) => {
  const state = setup();
  const name = 'leaf_company_whatsapp_send';
  const input = {
    ...raw,
    text: 'Approved message with uncertain provider outcome',
  };
  const link =
    '/whatsapp?accountId=12345678-1234-4234-a234-123456789012&chatId=123%40s.whatsapp.net&source=chat';
  const resolveOutboundLink = jest.fn(async () => link);
  Object.assign(state.options, { resolveOutboundLink });
  const proposed = await state.review(name, input);
  await state.approve(proposed, name);
  if (error) state.send.mockRejectedValueOnce(error);
  else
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
    status: error ? 'uncertain' : 'unknown',
    providerAcceptanceOnly: false,
    outbound: {
      status: 'uncertain',
      linkAvailability: 'available',
      uncertainLink: link,
    },
    finalText: input.text,
    approvalStatus: 'approved',
  });
  const plan = [...state.events.values()].find((event) => event.eventType === 'action_planned');
  expect(resolveOutboundLink).toHaveBeenLastCalledWith(
    expect.objectContaining({
      accountId: raw.accountId,
      chatId: raw.chatId,
      projectId: raw.groupId,
    }),
    'uncertain',
    plan?.actionId,
  );
  expect(state.send).toHaveBeenCalledTimes(1);
  expect([...state.events.values()].some((event) => event.eventType === 'action_completed')).toBe(
    false,
  );
});
it.each([
  ['authorize', 'WHATSAPP_ACTION_FORBIDDEN'],
  ['assertCapability', 'CAPABILITY_HUB_NOT_AVAILABLE'],
] as const)(
  'rechecks %s before dispatch even after human draft confirmation',
  async (check, code) => {
    const state = setup();
    const name = 'leaf_company_whatsapp_send';
    const input = { ...raw, text: 'Confirmed text' };
    const proposed = await state.review(name, input);
    await state.approve(proposed, name);
    state.options[check].mockRejectedValueOnce(new FoundationError(code));
    await expect(
      state.invoke(
        'send',
        whatsappActionInputs.send.parse(proposed),
        { ...state.call, toolName: name },
        10000,
      ),
    ).rejects.toMatchObject({ code });
    expect(state.send).not.toHaveBeenCalled();
  },
);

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
      await assertReady({
        authorize: async () => ({
          tenantId: generation.tenantId,
          riverUserId: generation.userId,
          leafUserId: 'verified-leaf',
          sessionId: 'session',
        }),
      });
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
