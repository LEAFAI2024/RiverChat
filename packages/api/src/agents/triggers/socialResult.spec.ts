import {
  createSocialGenerationReader,
  createSocialGenerationTenantAuthorizer,
  readSocialModelResult,
} from './socialResult';

const identity = {
  tenantId: 't',
  userId: 'u',
  deliveryKey: 'k',
  deliveryId: 'd',
  sourceId: 's',
  messageId: 'h',
  agentId: 'a',
};
const admission = { conversationId: 'c', streamId: 's', generationCreatedAt: 10 };
const generation = {
  userId: 'u',
  tenantId: 't',
  conversationId: 'c',
  agentId: 'a',
  createdAt: 10,
  status: 'complete' as const,
  responseMessageId: 'm',
};
const message = {
  user: 'u',
  conversationId: 'c',
  messageId: 'm',
  isCreatedByUser: false,
  text: 'actual reply',
};
const deps = () => ({
  authorizeGenerationTenant: jest.fn(
    async (_identity: typeof identity, tenantId: string | undefined) =>
      tenantId === identity.tenantId,
  ),
  readAdmission: jest.fn().mockResolvedValue(admission),
  readGeneration: jest.fn().mockResolvedValue(generation),
  readMessage: jest.fn().mockResolvedValue(message),
});

it('returns only the persisted response belonging to the exact admitted generation', async () => {
  const d = deps();
  expect(await readSocialModelResult(d, identity)).toEqual({
    status: 'complete',
    text: 'actual reply',
    responseMessageId: 'm',
    conversationId: 'c',
  });
  expect(d.readAdmission).toHaveBeenCalledWith(identity);
});
it.each([
  { status: 'running' },
  { status: 'requires_action' },
  { terminalPersistencePending: true },
])('waits while generation or persistence is active', async (change) => {
  const d = deps();
  d.readGeneration.mockResolvedValue({ ...generation, ...change });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'pending' });
  expect(d.readMessage).not.toHaveBeenCalled();
});
it.each(['error', 'aborted'])('reports %s as failure', async (status) => {
  const d = deps();
  d.readGeneration.mockResolvedValue({ ...generation, status });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'failed' });
});
it.each([
  { tenantId: 'other' },
  { agentId: 'other' },
  { userId: 'other' },
  { conversationId: 'other' },
  { createdAt: 11 },
  { responseMessageId: undefined },
])('does not return a mismatched or incomplete generation', async (change) => {
  const d = deps();
  d.readGeneration.mockResolvedValue({ ...generation, ...change });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it.each([
  { user: 'other' },
  { conversationId: 'other' },
  { messageId: 'other' },
  { isCreatedByUser: true },
  { error: true },
  { unfinished: true },
])('does not return an invalid message', async (change) => {
  const d = deps();
  d.readMessage.mockResolvedValue({ ...message, ...change });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it('accepts a successfully persisted empty response for a one-way message', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({ ...message, text: '', content: [{ type: 'text', text: '' }] });
  expect(await readSocialModelResult(d, identity)).toMatchObject({ status: 'complete', text: '' });
});
it('does not manufacture a result when admission or generation is missing', async () => {
  const d = deps();
  d.readAdmission.mockResolvedValue(null);
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
  d.readAdmission.mockResolvedValue(admission);
  d.readGeneration.mockResolvedValue(null);
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it('propagates data source failures', async () => {
  const d = deps();
  d.readAdmission.mockRejectedValue(new Error('database unavailable'));
  await expect(readSocialModelResult(d, identity)).rejects.toThrow('database unavailable');
});
it('returns persisted visible text parts without exposing reasoning', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({
    ...message,
    content: [
      { type: 'think', text: 'private reasoning' },
      { type: 'text', text: { value: 'actual answer' } },
    ],
  });
  expect(await readSocialModelResult(d, identity)).toMatchObject({
    status: 'complete',
    text: 'actual answer',
  });
});
it('does not treat reasoning-only content as a response', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({
    ...message,
    content: [{ type: 'think', text: 'private reasoning' }],
  });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it('does not treat reasoning and an empty text block as an empty completed reply', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({
    ...message,
    text: '',
    content: [
      { type: 'think', text: 'private reasoning' },
      { type: 'text', text: '' },
    ],
  });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it('does not accept malformed stored text parts', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({ ...message, content: [{ type: 'text', text: 123 }] });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});
it('reads identity and persistence from the generation job metadata', async () => {
  const reader = createSocialGenerationReader(async () => ({
    status: 'complete',
    createdAt: 10,
    metadata: {
      userId: 'u',
      tenantId: 't',
      conversationId: 'c',
      agent_id: 'a',
      responseMessageId: 'm',
      terminalPersistencePending: true,
    },
  }));
  expect(await reader('s')).toMatchObject({ ...generation, terminalPersistencePending: true });
});
it('handles a generation no longer present in the job store', async () => {
  const reader = createSocialGenerationReader(async () => undefined);
  expect(await reader('expired')).toBeNull();
});
it('does not expose legacy reasoning blocks', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({ ...message, text: ':::thinking secret::: actual answer' });
  expect(await readSocialModelResult(d, identity)).toMatchObject({
    status: 'complete',
    text: 'actual answer',
  });
});
it('does not return incomplete legacy reasoning', async () => {
  const d = deps();
  d.readMessage.mockResolvedValue({ ...message, text: ':::thinking secret' });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});

it('verifies generation tenant against authoritative native scope, including local users', async () => {
  const readPrincipal = jest.fn(async () => ({ id: 'u' }));
  const resolveScope = jest.fn(async () => ({ kind: 'absent' as const }));
  const authorize = createSocialGenerationTenantAuthorizer({ readPrincipal, resolveScope });
  const d = deps();
  d.authorizeGenerationTenant = authorize as typeof d.authorizeGenerationTenant;
  d.readGeneration.mockResolvedValue({ ...generation, tenantId: undefined });
  expect(await readSocialModelResult(d, identity)).toMatchObject({ status: 'complete' });
  d.readGeneration.mockResolvedValue({ ...generation, tenantId: 'other' });
  expect(await readSocialModelResult(d, identity)).toEqual({ status: 'unknown' });
});

it('rejects a generation in a different native tenant or with a missing owner', async () => {
  const readPrincipal = jest.fn(async () => ({ id: 'u', tenantId: 'identity' }));
  const resolveScope = jest.fn(async () => ({ kind: 'tenant' as const, tenantId: 'native' }));
  const authorize = createSocialGenerationTenantAuthorizer({ readPrincipal, resolveScope });
  expect(await authorize(identity, 'native')).toBe(true);
  expect(await authorize(identity, 'other')).toBe(false);
  expect(await authorize(identity, undefined)).toBe(false);
  readPrincipal.mockResolvedValueOnce({ id: 'other', tenantId: 'identity' });
  expect(await authorize(identity, 'native')).toBe(false);
});

it('fails closed if native authority cannot resolve the owner', async () => {
  const authorize = createSocialGenerationTenantAuthorizer({
    readPrincipal: async () => null,
    resolveScope: async () => ({ kind: 'absent' }),
  });
  expect(await authorize(identity, undefined)).toBe(false);
  const unavailable = createSocialGenerationTenantAuthorizer({
    readPrincipal: async () => ({ id: 'u' }),
    resolveScope: async () => {
      throw new Error('authority unavailable');
    },
  });
  await expect(unavailable(identity, undefined)).rejects.toThrow('authority unavailable');
});
