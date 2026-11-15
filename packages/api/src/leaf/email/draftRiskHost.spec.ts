import type { Agent } from 'librechat-data-provider';
import type { Request } from 'express';
import { createManualDraftRiskHost } from './draftRiskHost';

const mockGetOptions = jest.fn();
const mockInvoke = jest.fn();
const mockInitializeModel = jest.fn();
jest.mock('~/endpoints/config/providers', () => ({
  getProviderConfig: () => ({ getOptions: mockGetOptions, overrideProvider: 'openAI' }),
}));
jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  initializeModel: (...args: unknown[]) => mockInitializeModel(...args),
}));

const scope = { tenantId: 'tenant', userId: 'owner', sessionId: 'a'.repeat(64) };
const draft = {
  mailboxId: 'b'.repeat(24),
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 1,
  uidValidity: 2,
  projectId: 'project',
  conversationId: 'chat',
};
const content = {
  action: 'send' as const,
  to: ['recipient@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hello',
  text: 'Hello',
  attachments: [],
};
const db = { getUserKey: jest.fn(), getUserKeyValues: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  mockGetOptions.mockResolvedValue({ llmConfig: { model: 'server-model' } });
  mockInitializeModel.mockReturnValue({ invoke: mockInvoke });
  mockInvoke.mockResolvedValue({
    content: JSON.stringify({
      quotation: 'no',
      factors: {
        risk: 0,
        urgency: 0,
        importance: 0,
        sensitivity: 0,
        financialLevel: 0,
        exposure: 0,
        contact: 0,
        amount: 'A0',
        delayImpact: 0,
        legalReputation: 0,
      },
    }),
  });
});

it('uses only the authorized server agent and passes edited content as untrusted data', async () => {
  const agent = {
    id: 'server-agent',
    provider: 'openAI',
    model: 'server-model',
    model_parameters: {},
  } as Agent;
  const resolveAuthorizedAgent = jest.fn().mockResolvedValue(agent);
  const classify = createManualDraftRiskHost({
    resolveAuthorizedAgent,
    db,
    loadConfig: jest.fn().mockResolvedValue({}),
  });
  const request = {
    user: { id: scope.userId },
    config: {},
    body: { provider: 'client-fake', model: 'client-fake' },
  } as unknown as Request;
  const result = await classify(scope, draft, content, request);
  expect(result.quotation).toBe('no');
  expect(resolveAuthorizedAgent).toHaveBeenCalledWith(scope, draft, request, {});
  expect(mockGetOptions).toHaveBeenCalledWith(
    expect.objectContaining({
      endpoint: 'openAI',
      model_parameters: expect.objectContaining({ model: 'server-model' }),
    }),
  );
  expect(mockInitializeModel).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'openAI',
      clientOptions: expect.objectContaining({ model: 'server-model', streaming: false }),
    }),
  );
  expect(mockInvoke.mock.calls[0][0][1].content).toContain('Hello');
});

it('rejects missing, foreign or unauthorized request context before loading a model', async () => {
  const resolveAuthorizedAgent = jest.fn().mockResolvedValue(null);
  const classify = createManualDraftRiskHost({
    resolveAuthorizedAgent,
    db,
    loadConfig: jest.fn().mockResolvedValue({}),
  });
  await expect(classify(scope, draft, content)).rejects.toThrow('EMAIL_DRAFT_MODEL_UNAVAILABLE');
  const other = { user: { id: 'other' }, config: {} } as unknown as Request;
  await expect(classify(scope, draft, content, other)).rejects.toThrow(
    'EMAIL_DRAFT_MODEL_UNAVAILABLE',
  );
  expect(resolveAuthorizedAgent).not.toHaveBeenCalled();
  const owner = { user: { id: scope.userId }, config: {} } as unknown as Request;
  await expect(classify(scope, draft, content, owner)).rejects.toThrow(
    'EMAIL_DRAFT_MODEL_UNAVAILABLE',
  );
  expect(mockGetOptions).not.toHaveBeenCalled();
});

it('loads the authenticated user configuration when the email route has no request config', async () => {
  const agent = {
    id: 'server-agent',
    provider: 'openAI',
    model: 'server-model',
    model_parameters: {},
  } as Agent;
  const loadConfig = jest.fn().mockResolvedValue({ endpoints: {} });
  const classify = createManualDraftRiskHost({
    resolveAuthorizedAgent: jest.fn().mockResolvedValue(agent),
    db,
    loadConfig,
  });
  const user = { id: scope.userId };
  await expect(
    classify(scope, draft, content, { user } as unknown as Request),
  ).resolves.toMatchObject({ quotation: 'no' });
  expect(loadConfig).toHaveBeenCalledWith(user);
  expect(mockGetOptions).toHaveBeenCalledWith(
    expect.objectContaining({ runtime: expect.objectContaining({ appConfig: { endpoints: {} } }) }),
  );
});
