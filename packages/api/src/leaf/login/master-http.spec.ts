import express from 'express';
import request from 'supertest';
import type { LeafConversationStore } from './conversations';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from './bridge';
import type { LeafDraftStore } from './drafts';
import { FoundationError } from '../foundation/types';
import { createLeafRouter } from './http';

const owner = { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' };
const conversationId = 'a0000000-0000-4000-8000-000000000001';
const room = { type: 'single', groupIds: ['1'] };
const resolveMaster = jest.fn();
const claimMaster = jest.fn();
const removeMissingMaster = jest.fn();
const getOwnedConversation = jest.fn();
const getMasterAgentId = jest.fn();

function app() {
  const server = express();
  server.use(express.json());
  server.use(
    createLeafRouter({
      conversations: {
        masterConversation: resolveMaster,
        claimMasterConversation: claimMaster,
        removeMissingMasterConversation: removeMissingMaster,
      } as unknown as LeafConversationStore,
      bridge: {
        context: jest.fn().mockResolvedValue(owner),
        sessionContext: jest
          .fn()
          .mockResolvedValue({ context: owner, expiresAt: '2026-12-01T00:00:00Z' }),
        cacheKey: () => 'synthetic-test-key',
      } as unknown as LeafLoginBridge,
      foundation: {
        readWorkspaceContext: jest.fn().mockResolvedValue({ groups: [], room: null }),
      } as unknown as LeafFoundation,
      drafts: {} as LeafDraftStore,
      getOwnedConversation,
      getMasterAgentId,
      publicOrigin: 'http://localhost',
      secureCookies: false,
      ready: Promise.resolve(),
      loginReady: Promise.resolve(),
      requireAuth: (_req, _res, next) => next(),
      loginLimiter: (_req, _res, next) => next(),
      checkBan: (_req, _res, next) => next(),
      getNativeUserId: () => owner.riverUserId,
      issueNativeSession: async () => {},
      reportFailure: () => {},
    }),
  );
  return server;
}

beforeEach(() => {
  jest.resetAllMocks();
  getOwnedConversation.mockResolvedValue(true);
  removeMissingMaster.mockResolvedValue(true);
  getMasterAgentId.mockResolvedValue('configured-master');
});

it('provides the deployment Master identity independently of its display name or favorites', async () => {
  const response = await request(app()).get('/context');
  expect(response.status).toBe(200);
  expect(response.body.masterAgentId).toBe('configured-master');
});

it('distinguishes an unconfigured Master from an unavailable identity', async () => {
  getMasterAgentId.mockResolvedValue(null);
  const response = await request(app()).get('/context');
  expect(response.status).toBe(200);
  expect(response.body).toHaveProperty('masterAgentId', null);
});

it('does not publish context when the configured Master lookup fails', async () => {
  getMasterAgentId.mockRejectedValue(new Error('sensitive-provider-detail'));
  const response = await request(app()).get('/context');
  expect(response.status).not.toBe(200);
  expect(response.body.masterAgentId).toBeUndefined();
  expect(JSON.stringify(response.body)).not.toContain('sensitive-provider-detail');
});

it('resolves a previously bound Master and repairs only a missing native conversation', async () => {
  resolveMaster.mockResolvedValue(conversationId);
  const response = await request(app())
    .post('/master/conversation/resolve')
    .set('Origin', 'http://localhost')
    .send({ room });
  expect(response.status).toBe(200);
  expect(response.body.conversationId).toBe(conversationId);
  expect(resolveMaster).toHaveBeenCalledWith(owner, room);
  getOwnedConversation.mockResolvedValue(false);
  resolveMaster.mockResolvedValueOnce(conversationId).mockResolvedValueOnce(null);
  const repaired = await request(app())
    .post('/master/conversation/resolve')
    .set('Origin', 'http://localhost')
    .send({ room });
  expect(repaired.status).toBe(200);
  expect(repaired.body).toEqual({ conversationId: null });
  expect(removeMissingMaster).toHaveBeenCalledWith(owner, room, conversationId);
});

it('does not hide a missing native conversation when the stale binding remains', async () => {
  resolveMaster.mockResolvedValue(conversationId);
  getOwnedConversation.mockResolvedValue(false);
  removeMissingMaster.mockResolvedValue(false);
  const response = await request(app())
    .post('/master/conversation/resolve')
    .set('Origin', 'http://localhost')
    .send({ room });
  expect(response.status).not.toBe(200);
  expect(response.body.conversationId).toBeUndefined();
  expect(removeMissingMaster).toHaveBeenCalledWith(owner, room, conversationId);
});

it('does not let another user claim a conversation', async () => {
  getOwnedConversation.mockResolvedValue(false);
  const response = await request(app())
    .post('/master/conversation/claim')
    .set('Origin', 'http://localhost')
    .send({ room, conversationId });
  expect(response.status).not.toBe(200);
  expect(claimMaster).not.toHaveBeenCalled();
});

it('claims and revalidates the canonical Master conversation', async () => {
  claimMaster.mockResolvedValue(conversationId);
  resolveMaster.mockResolvedValue(conversationId);
  const response = await request(app())
    .post('/master/conversation/claim')
    .set('Origin', 'http://localhost')
    .send({ room, conversationId });
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ conversationId });
  expect(claimMaster).toHaveBeenCalledWith(owner, conversationId, room);
  expect(resolveMaster).toHaveBeenCalledWith(owner, room);
});

it('checks the winning conversation after a concurrent claim', async () => {
  claimMaster.mockResolvedValue(conversationId);
  getOwnedConversation.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const response = await request(app())
    .post('/master/conversation/claim')
    .set('Origin', 'http://localhost')
    .send({ room, conversationId });
  expect(response.status).not.toBe(200);
  expect(response.body.conversationId).toBeUndefined();
});

it('fails closed if Group access changes while resolving a Master', async () => {
  resolveMaster
    .mockResolvedValueOnce(conversationId)
    .mockRejectedValueOnce(new FoundationError('CONVERSATION_SCOPE_NOT_USABLE'));
  const response = await request(app())
    .post('/master/conversation/resolve')
    .set('Origin', 'http://localhost')
    .send({ room });
  expect(response.status).not.toBe(200);
  expect(response.body.conversationId).toBeUndefined();
});
