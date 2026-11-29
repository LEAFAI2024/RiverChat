import type { Request, RequestHandler, Response } from 'express';
import type { TSpecsConfig } from 'librechat-data-provider';
import { createMasterConversationBootstrapHandler } from './masterConversationBootstrap';

const openAISpecs: TSpecsConfig = {
  enforce: true,
  prioritize: true,
  list: [
    {
      name: 'leaf-assistant',
      label: 'LEAF Assistant',
      preset: { endpoint: 'openAI', model: 'gpt-4o' },
    },
  ],
};
const agentSpecs: TSpecsConfig = {
  enforce: true,
  prioritize: true,
  list: [
    {
      name: 'leaf-assistant-agent',
      label: 'LEAF Assistant',
      preset: { endpoint: 'agents', agent_id: 'master-agent' },
    },
  ],
};
const requestBody = { leafRoom: { type: 'single', groupIds: ['764'] } };

function setup(
  modelSpecs: TSpecsConfig | null = agentSpecs,
  masterAgentId: string | null = 'master-agent',
) {
  const getMasterAgentId = jest.fn(async () => masterAgentId);
  const resolveAuthorizedAgentModel = jest.fn(async (_req: Request, _agentId: string) => 'gpt-4o');
  const canUseOpenAIModel = jest.fn(async (_req: Request, _model: string) => true);
  const captureConversation = jest.fn(
    async (
      _req: Request,
      _res: Response,
      _conversationId: string,
      _isNew: boolean,
      _protocol: number,
    ) => true,
  );
  const saveConversation = jest.fn(
    async (_req: Request, conversation: Record<string, unknown>) => conversation,
  );
  const rollbackConversation = jest.fn(async () => {});
  const claimMasterConversation = jest.fn(
    async (_req: Request, conversationId: string) => conversationId,
  );
  const resolveMasterConversation = jest.fn(async () => null as string | null);
  const getOwnedConversation = jest.fn(async (_req: Request, conversationId: string) => ({
    conversationId,
  }));
  const reportFailure = jest.fn();
  const handler = createMasterConversationBootstrapHandler({
    isLeafUser: () => true,
    getModelSpecs: () => modelSpecs ?? undefined,
    getMasterAgentId,
    resolveAuthorizedAgentModel,
    canUseOpenAIModel,
    captureConversation,
    saveConversation,
    rollbackConversation,
    claimMasterConversation,
    resolveMasterConversation,
    getOwnedConversation,
    reportFailure,
  });
  return {
    handler,
    getMasterAgentId,
    resolveAuthorizedAgentModel,
    canUseOpenAIModel,
    captureConversation,
    saveConversation,
    rollbackConversation,
    claimMasterConversation,
    resolveMasterConversation,
    getOwnedConversation,
    reportFailure,
  };
}

async function invoke(handler: RequestHandler, body: unknown) {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(statusCode: number) {
      this.statusCode = statusCode;
      return this;
    },
    json(value: unknown) {
      this.body = value;
      return this;
    },
    end() {
      return this;
    },
  };
  await handler({ body } as Request, response as unknown as Response, jest.fn());
  return {
    status: response.statusCode,
    body: response.body as Record<string, unknown> | undefined,
  };
}

it('resolves an OpenAI Master model from the enforced server policy', async () => {
  const fixture = setup(openAISpecs);
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(201);
  expect(fixture.canUseOpenAIModel).toHaveBeenCalledWith(expect.anything(), 'gpt-4o');
  expect(fixture.getMasterAgentId).not.toHaveBeenCalled();
  expect(fixture.saveConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ endpoint: 'openAI', model: 'gpt-4o', spec: 'leaf-assistant' }),
  );
  expect(fixture.claimMasterConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(String),
    requestBody.leafRoom,
  );
});

it('verifies a tab RC selection during capture and persists only the Group pointer scope', async () => {
  const fixture = setup(openAISpecs);
  const room = {
    type: 'single',
    groupIds: ['764'],
    rcSelection: { id: 'assignment-764', version: 3 },
  };

  const result = await invoke(fixture.handler, { leafRoom: room });

  expect(result.status).toBe(201);
  expect(fixture.captureConversation.mock.calls[0]?.[0]).toMatchObject({
    body: { leafRoom: room },
  });
  expect(fixture.claimMasterConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(String),
    { type: 'single', groupIds: ['764'] },
  );
});

it('rejects an invalid tab RC selection before creating a conversation', async () => {
  const fixture = setup(openAISpecs);
  const result = await invoke(fixture.handler, {
    leafRoom: {
      type: 'single',
      groupIds: ['764'],
      rcSelection: { id: 'assignment-764', version: Number.MAX_SAFE_INTEGER + 1 },
    },
  });

  expect(result.status).toBe(400);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_REQUEST_INVALID');
  expect(fixture.captureConversation).not.toHaveBeenCalled();
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});

it('resolves the Master Agent only from the matching tenant setting and authorized record', async () => {
  const fixture = setup();
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(201);
  expect(fixture.getMasterAgentId).toHaveBeenCalledTimes(1);
  expect(fixture.resolveAuthorizedAgentModel).toHaveBeenCalledWith(
    expect.anything(),
    'master-agent',
  );
  expect(fixture.saveConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      endpoint: 'agents',
      agent_id: 'master-agent',
      model: 'gpt-4o',
      spec: 'leaf-assistant-agent',
    }),
  );
});

it('rejects a mismatch between the enforced Agent and tenant Master setting before writes', async () => {
  const fixture = setup(agentSpecs, 'different-agent');
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_AGENT_CONFIGURATION_MISMATCH');
  expect(fixture.resolveAuthorizedAgentModel).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});

it('reports an unavailable Master when the tenant has no configured Agent', async () => {
  const fixture = setup(agentSpecs, null);
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_AGENT_CONFIGURATION_UNAVAILABLE');
  expect(fixture.resolveAuthorizedAgentModel).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('fails closed when the tenant setting cannot be read', async () => {
  const fixture = setup();
  fixture.getMasterAgentId.mockRejectedValue(new Error('settings unavailable'));
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_UNAVAILABLE');
  expect(fixture.captureConversation).not.toHaveBeenCalled();
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});

it('does not create a Master chat when its Agent is not authorized', async () => {
  const fixture = setup();
  fixture.resolveAuthorizedAgentModel.mockResolvedValue(null);
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(403);
  expect(result.body?.error_code).toBe('MASTER_AGENT_DENIED');
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('rejects client-selected model or Agent fields', async () => {
  const fixture = setup();
  const result = await invoke(fixture.handler, {
    ...requestBody,
    endpoint: 'agents',
    agent_id: 'attacker-agent',
    model: 'other',
  });
  expect(result.status).toBe(400);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_REQUEST_INVALID');
  expect(fixture.getMasterAgentId).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('fails closed when model policy is missing or ambiguous', async () => {
  const ambiguousSpecs = { ...agentSpecs, list: [...agentSpecs.list, ...agentSpecs.list] };
  const fixture = setup(ambiguousSpecs);
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('LEAF_MODEL_POLICY_REQUIRED');
  expect(fixture.getMasterAgentId).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('rejects invalid Group scope before reading Agent settings', async () => {
  const fixture = setup();
  const result = await invoke(fixture.handler, {
    leafRoom: { type: 'single', groupIds: [764] },
  });
  expect(result.status).toBe(400);
  expect(fixture.getMasterAgentId).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('admits authorized multi-Group Master scope and persists after capture', async () => {
  const fixture = setup(openAISpecs);
  const result = await invoke(fixture.handler, {
    leafRoom: { type: 'all-group', groupIds: ['764', '765'] },
  });
  expect(result.status).toBe(201);
  expect(fixture.captureConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.any(String),
    true,
    2,
  );
  expect(fixture.saveConversation).toHaveBeenCalledTimes(1);
});

it('does not save if Group capture rejects the request', async () => {
  const fixture = setup(openAISpecs);
  fixture.captureConversation.mockImplementation(async (_req, res) => {
    res.status(403).end();
    return false;
  });
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(403);
  expect(fixture.saveConversation).not.toHaveBeenCalled();
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(expect.anything(), expect.any(String));
});

it('reports cleanup failure when Group capture fails after creating a scope', async () => {
  const fixture = setup(openAISpecs);
  fixture.captureConversation.mockImplementation(async (_req, res) => {
    res.status(403).end();
    return false;
  });
  fixture.rollbackConversation.mockRejectedValue(new Error('scope cleanup failed'));

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(403);
  expect(fixture.saveConversation).not.toHaveBeenCalled();
  expect(fixture.reportFailure).toHaveBeenCalledWith(expect.any(Error));
});

it('compensates the captured binding if native conversation storage fails', async () => {
  const fixture = setup(openAISpecs);
  fixture.saveConversation.mockRejectedValue(new Error('storage unavailable'));
  const result = await invoke(fixture.handler, requestBody);
  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_UNAVAILABLE');
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(expect.anything(), expect.any(String));
});

it('does not claim a Master pointer when saveConvo resolves with its error result', async () => {
  const fixture = setup(openAISpecs);
  fixture.saveConversation.mockResolvedValue({ message: 'Error saving conversation' });

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_UNAVAILABLE');
  expect(fixture.claimMasterConversation).not.toHaveBeenCalled();
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(expect.anything(), expect.any(String));
});

it('does not claim a Master pointer for a different saved conversation', async () => {
  const fixture = setup(openAISpecs);
  fixture.saveConversation.mockResolvedValue({ conversationId: 'unexpected-conversation' });

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_UNAVAILABLE');
  expect(fixture.claimMasterConversation).not.toHaveBeenCalled();
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(expect.anything(), expect.any(String));
});

it('removes the losing bootstrap when another tab claims the Master first', async () => {
  const fixture = setup(openAISpecs);
  const winnerId = '33333333-3333-4333-8333-333333333333';
  fixture.claimMasterConversation.mockResolvedValue(winnerId);
  fixture.getOwnedConversation.mockResolvedValue({ conversationId: winnerId, title: 'Existing' });

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ conversationId: winnerId });
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.not.stringMatching(winnerId),
  );
});

it('reconciles a lost claim response before deciding whether to compensate', async () => {
  const fixture = setup(openAISpecs);
  fixture.claimMasterConversation.mockRejectedValue(new Error('claim response lost'));
  const claimedId = '44444444-4444-4444-8444-444444444444';
  fixture.resolveMasterConversation.mockResolvedValue(claimedId);

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ conversationId: claimedId });
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.not.stringMatching(claimedId),
  );
});

it('preserves the created conversation when a failed claim response already committed it', async () => {
  const fixture = setup(openAISpecs);
  fixture.claimMasterConversation.mockRejectedValue(new Error('claim response lost'));
  fixture.resolveMasterConversation.mockImplementation(async (_req, _room) => {
    const saved = fixture.saveConversation.mock.results[0]?.value;
    const conversation = await saved;
    return conversation?.conversationId as string;
  });

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(201);
  expect(fixture.rollbackConversation).not.toHaveBeenCalled();
});

it('compensates a saved conversation when claim failed and no Master pointer exists', async () => {
  const fixture = setup(openAISpecs);
  fixture.claimMasterConversation.mockRejectedValue(new Error('claim unavailable'));
  fixture.resolveMasterConversation.mockResolvedValue(null);

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_UNAVAILABLE');
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(expect.anything(), expect.any(String));
});

it('preserves the saved conversation when claim outcome cannot be reconciled', async () => {
  const fixture = setup(openAISpecs);
  fixture.claimMasterConversation.mockRejectedValue(new Error('claim response lost'));
  fixture.resolveMasterConversation.mockRejectedValue(new Error('Master lookup unavailable'));

  const result = await invoke(fixture.handler, requestBody);

  expect(result.status).toBe(503);
  expect(result.body?.error_code).toBe('MASTER_BOOTSTRAP_RECONCILIATION_REQUIRED');
  expect(fixture.rollbackConversation).not.toHaveBeenCalled();
});
