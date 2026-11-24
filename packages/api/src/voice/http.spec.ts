import { Client } from 'pg';
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import type { IUser } from '@librechat/data-schemas';
import type { VoiceInputRepository, VoiceInputRow } from './input';
import type { VoiceAdmissionQueryExecutor } from './admissions';
import type { VoiceConversationIdentity } from './http';
import type { EngineCapabilities } from './client';
import { FoundationError } from '../leaf/foundation/types';
import { createVoiceReadiness } from './readiness';
import { createEngineClient } from './client';
import { createVoiceRouter } from './http';

const origin = 'http://127.0.0.1:33090';
const conversationId = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';
const voiceSessionId = '12345678-1234-4234-8234-123456789abc';
const requestId = '87654321-4321-4321-8321-abcdefabcdef';
const owner = {
  tenantId: 'tenant-1',
  riverUserId: 'river-1',
  leafUserId: 'leaf-1',
  sessionId: 'a'.repeat(64),
};

async function waitForSignal(signal: Promise<void>, message: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      signal,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 1500);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function setup(
  authenticated = true,
  inputRepository?: VoiceInputRepository,
  fencingV2 = false,
  ready = () => Promise.resolve(),
) {
  let admissionClosed = false;
  let engineClosed = false;
  let closeClaimToken: string | null = null;
  let closeEngineConfirmed = false;
  let admissionTail = Promise.resolve();
  let onOpenAdmissionAttempt: (() => void) | undefined;
  let openAdmissionCommitFailure: Error | undefined;
  const transactionClient = new Client();
  const withAdmissionLock = async <T>(operation: () => Promise<T>): Promise<T> => {
    const previous = admissionTail;
    let release!: () => void;
    admissionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  };
  const admissionBinding = () => ({
    sessionId: voiceSessionId,
    requestId: '87654321-4321-4321-8321-abcdefabcdef',
    conversationId,
    groupId: '764',
    agentId: 'agent_verified',
    endpoint: 'agents',
    model: 'gpt-4o',
    expiresAt: '2026-10-09T10:00:00Z',
    closedAt: admissionClosed ? new Date() : null,
    cleanupPendingAt: null as Date | null,
  });
  const withOpenAdmission = async <T>(
    _owner: typeof owner,
    _sessionId: string,
    operation: (
      binding: ReturnType<typeof admissionBinding>,
      queryExecutor: VoiceAdmissionQueryExecutor,
    ) => Promise<T>,
  ): Promise<T> => {
    onOpenAdmissionAttempt?.();
    return withAdmissionLock(async () => {
      if (admissionClosed) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      if (closeClaimToken) throw new FoundationError('VOICE_ADMISSION_CLOSE_IN_PROGRESS');
      const value = await operation(admissionBinding(), transactionClient);
      if (openAdmissionCommitFailure) {
        const error = openAdmissionCommitFailure;
        openAdmissionCommitFailure = undefined;
        throw error;
      }
      return value;
    });
  };
  const withJournalAdmission = async <T>(
    _owner: typeof owner,
    _sessionId: string,
    operation: (
      binding: ReturnType<typeof admissionBinding>,
      queryExecutor: VoiceAdmissionQueryExecutor,
    ) => Promise<T>,
  ): Promise<T> => {
    onOpenAdmissionAttempt?.();
    return withAdmissionLock(async () => {
      if (admissionClosed) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      const value = await operation(admissionBinding(), transactionClient);
      if (openAdmissionCommitFailure) {
        const error = openAdmissionCommitFailure;
        openAdmissionCommitFailure = undefined;
        throw error;
      }
      return value;
    });
  };
  const journal = { append: jest.fn(async () => undefined), read: jest.fn(async () => []) };
  const admission = (requestId: string) => ({
    contract_version: '1' as const,
    voice_session_id: voiceSessionId,
    request_id: requestId,
    expires_at: '2026-10-09T10:00:00Z',
    expired: false,
    media_ready: false as const,
    join_allowed: false as const,
  });
  const engine = {
    capabilities: jest.fn(
      async (): Promise<EngineCapabilities> => ({
        contract_version: '1' as const,
        admission_available: true as const,
        external_answer_supported: true as const,
        media_ready: false as const,
        supported_languages: ['en'] as ['en'],
        session_ttl_seconds: 1800,
        media_join_available: true,
        status: 'WORKER_HEALTHY_NOT_CALL_READY' as const,
      }),
    ),
    create: jest.fn(
      async (input: Parameters<ReturnType<typeof createEngineClient>['create']>[0]) => ({
        ...admission(input.request_id),
        state: 'prepared' as const,
        admission_ticket: 'server-only-ticket',
      }),
    ),
    status: jest.fn(async () => ({
      ...admission('87654321-4321-4321-8321-abcdefabcdef'),
      state: engineClosed ? ('closed' as const) : ('prepared' as const),
    })),
    join: jest.fn(async () => ({
      contract_version: '1' as const,
      voice_session_id: voiceSessionId,
      server_url: 'ws://127.0.0.1:7880',
      participant_token: 'join-jwt',
      participant_identity: `voice-user-${voiceSessionId}`,
      room_name: `ve-${voiceSessionId}`,
      agent_name: 'leaf-external-voice' as const,
      token_ttl_seconds: 60,
      topic: 'leaf.voice.v1' as const,
      media_ready: false as const,
      join_allowed: true as const,
      state: 'connecting' as const,
    })),
    close: jest.fn(async () => {
      engineClosed = true;
      return {
        ...admission('87654321-4321-4321-8321-abcdefabcdef'),
        state: 'closed' as const,
      };
    }),
  };
  const bridge = { context: jest.fn(async () => owner) };
  const conversations = {
    get: jest.fn(async () => ({
      type: 'single' as const,
      groupIds: ['764'],
      state: 'READY' as const,
      updatedAt: '2026-10-09T00:00:00Z',
    })),
  };
  const admissions = {
    save: jest.fn(async () => undefined),
    saveForCleanup: jest.fn(async () => undefined),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => '87654321-4321-4321-8321-abcdefabcdef'),
    markEngineClosedForTenant: jest.fn(async () => undefined),
    deferAcceptedClose: jest.fn(async () => {
      closeClaimToken = null;
    }),
    markClosedForTenant: jest.fn(async () => {
      admissionClosed = true;
      closeClaimToken = null;
    }),
    listOpen: jest.fn(async (_tenantId: string, _groupId?: string) =>
      admissionClosed ? [] : [voiceSessionId],
    ),
    get: jest.fn(async () => admissionBinding()),
    withOpenAdmission,
    withJournalAdmission,
    claimClose: jest.fn(async () =>
      withAdmissionLock(async () => {
        if (admissionClosed) return { state: 'closed' as const };
        if (closeClaimToken) {
          return {
            state: closeEngineConfirmed ? ('engine_confirmed' as const) : ('busy' as const),
          };
        }
        closeClaimToken = 'close-claim-token';
        return { state: 'claimed' as const, token: closeClaimToken };
      }),
    ),
    markEngineClosed: jest.fn(async (_owner: typeof owner, _sessionId: string, token: string) => {
      await withAdmissionLock(async () => {
        if (token !== closeClaimToken) {
          if (admissionClosed) return;
          throw new Error('claim token mismatch');
        }
        closeEngineConfirmed = true;
      });
    }),
    markClosed: jest.fn(async () =>
      withAdmissionLock(async () => {
        admissionClosed = true;
        closeClaimToken = null;
        closeEngineConfirmed = false;
      }),
    ),
    reconcileClosed: jest.fn(async () =>
      withAdmissionLock(async () => {
        admissionClosed = true;
        closeClaimToken = null;
        closeEngineConfirmed = false;
      }),
    ),
  };
  const settings = { isEnabled: jest.fn(async () => true) };
  const fencedEngine = {
    status: jest.fn(async () => ({ owner_epoch: 0, media_close_confirmed: false })),
    claim: jest.fn(async () => ({ owner_epoch: 1, media_close_confirmed: false })),
    close: jest.fn(async () => ({
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed' as const,
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_close_confirmed: true,
      server_close_accepted: true,
      media_room_delete_accepted_at: '2026-10-09T10:00:00Z',
      replay_safe_after: '2026-10-09T10:01:05Z',
      media_close_confirmed_at: '2026-10-09T10:02:00Z',
      media_room_absent_confirmed_at: '2026-10-09T10:02:00Z',
      worker_close_confirmed_at: '2026-10-09T10:02:00Z',
    })),
  };
  const credentials = {
    client: jest.fn(async () => engine),
    fencedClient: jest.fn(async () => fencedEngine as never),
  };
  const getVoiceConversation = jest.fn(
    async (): Promise<VoiceConversationIdentity> => ({
      endpoint: 'agents',
      model: 'gpt-4o',
      agentId: 'agent_verified',
    }),
  );
  const canUseVoiceAgent = jest.fn(async () => true);
  const canUseOpenAIModel = jest.fn(async () => true);
  const reportFailure = jest.fn();
  const app = express();
  app.use(express.json(), cookieParser());
  app.use(
    '/voice',
    createVoiceRouter({
      ready,
      requireAuth: (req, res, next) => {
        if (!authenticated) {
          res.status(401).end();
          return;
        }
        req.user = { id: owner.riverUserId, provider: 'leaf' } as IUser;
        next();
      },
      isLeafUser: () => true,
      getNativeUserId: () => owner.riverUserId,
      getOwnedConversation: jest.fn(async () => true),
      getVoiceConversation,
      canUseVoiceAgent,
      canUseOpenAIModel,
      bridge,
      conversations,
      admissions,
      journal,
      inputRepository: inputRepository ? () => inputRepository : undefined,
      settings,
      credentials,
      fencingV2,
      publicOrigin: origin,
      reportFailure,
    }),
  );
  return {
    journal,
    app,
    engine,
    fencedEngine,
    bridge,
    conversations,
    admissions,
    transactionClient,
    settings,
    credentials,
    getVoiceConversation,
    canUseVoiceAgent,
    canUseOpenAIModel,
    reportFailure,
    setOpenAdmissionAttemptHook: (hook?: () => void) => {
      onOpenAdmissionAttempt = hook;
    },
    setOpenAdmissionCommitFailure: (error: Error) => {
      openAdmissionCommitFailure = error;
    },
  };
}

async function expectJoinDeniedAfterAuthorizationRevocation(
  revoke: (test: ReturnType<typeof setup>) => void,
  expectedCode: string,
): Promise<void> {
  const test = setup();
  let signalLockHeld!: () => void;
  let releaseLock!: () => void;
  let signalJoinWaiting!: () => void;
  const lockHeld = new Promise<void>((resolve) => {
    signalLockHeld = resolve;
  });
  const lockGate = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const joinWaiting = new Promise<void>((resolve) => {
    signalJoinWaiting = resolve;
  });
  const heldLockRequest = test.admissions.withOpenAdmission(owner, voiceSessionId, async () => {
    signalLockHeld();
    await lockGate;
  });
  let joinRequest: Promise<{ status: number; body: { error_code?: string } }> | undefined;
  let joinStatus: number | undefined;
  let joinErrorCode: string | undefined;

  try {
    await waitForSignal(lockHeld, 'Admission row lock was not acquired');
    test.setOpenAdmissionAttemptHook(signalJoinWaiting);
    joinRequest = request(test.app)
      .post(`/voice/admission/${voiceSessionId}/join`)
      .set('Origin', origin)
      .set('Cookie', 'leaf_bridge=session')
      .then((response) => response);
    await waitForSignal(joinWaiting, 'Join did not wait for the held admission lock');
    revoke(test);
  } finally {
    releaseLock();
    await Promise.allSettled([heldLockRequest]);
    if (joinRequest) {
      const [joinSettled] = await Promise.allSettled([joinRequest]);
      if (joinSettled.status === 'fulfilled') {
        joinStatus = joinSettled.value.status;
        joinErrorCode = joinSettled.value.body.error_code;
      }
    }
  }

  expect(joinStatus).toBe(403);
  expect(joinErrorCode).toBe(expectedCode);
  expect(test.engine.join).not.toHaveBeenCalled();
}

it('persists the complete input chain only for the authorized open voice binding', async () => {
  const rows = new Map<string, VoiceInputRow>();
  const attach = jest.fn(async () => undefined);
  const insert = jest.fn(async (_user: string, row: VoiceInputRow) => {
    if (!rows.has(row.messageId)) rows.set(row.messageId, row);
    return rows.get(row.messageId)!;
  });
  const test = setup(true, {
    read: async (_user, _conversation, id) => rows.get(id) ?? null,
    insert,
    attach,
  });
  const text = 'Which one is cheaper?';
  const body = {
    conversation_id: conversationId,
    parent_message_id: '00000000-0000-0000-0000-000000000000',
    text,
    input_context: {
      source: 'livekit-chat-context-v1',
      selected_item_id: 'item_tail',
      items: [
        { item_id: 'item_prefix', text: 'If you compare France and USA,' },
        { item_id: 'item_tail', text },
      ],
    },
  };
  const send = (value: typeof body, requestOrigin = origin) =>
    request(test.app)
      .post(`/voice/admission/${voiceSessionId}/input`)
      .set('Origin', requestOrigin)
      .set('Cookie', 'leaf_bridge=session')
      .send(value);
  await send(body, 'http://other.invalid').expect(403);
  await send({ ...body, conversation_id: '12345678-1234-4234-8234-123456789abc' }).expect(403);
  expect(insert).not.toHaveBeenCalled();
  const response = await send(body).expect(201);
  expect(rows.size).toBe(2);
  expect(rows.get(response.body.messageId)?.parentMessageId).toBe(response.body.parentMessageId);
  expect(rows.get(response.body.parentMessageId)?.text).toBe('If you compare France and USA,');
  await send(body).expect(201);
  expect(rows.size).toBe(2);
  test.settings.isEnabled.mockResolvedValue(false);
  insert.mockClear();
  await send(body).expect(403);
  expect(insert).not.toHaveBeenCalled();
  expect(test.engine.join).not.toHaveBeenCalled();
});

it('persists timing without accepting transcripts and reads after a fresh request', async () => {
  const test = setup();
  const event = {
    event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
    event: 'native.cancel_start',
    timestamp: '2026-10-10T17:24:23.000Z',
    elapsed_ms: 250,
    engine_initiated: true,
  };
  await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ conversation_id: conversationId, events: [event] })
    .expect(201);
  expect(test.journal.append).toHaveBeenCalledWith(owner, voiceSessionId, conversationId, [event]);
  await request(test.app)
    .get(`/voice/admission/${voiceSessionId}/events`)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  expect(test.journal.read).toHaveBeenCalledWith(owner, voiceSessionId, 0);
  await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ conversation_id: conversationId, events: [{ ...event, text: 'private transcript' }] })
    .expect(400);
  expect(test.journal.append).toHaveBeenCalledTimes(1);
});

it('requires authentication before resolving a voice admission', async () => {
  const test = setup(false);
  const result = await request(test.app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(401);
  expect(test.bridge.context).not.toHaveBeenCalled();
  expect(test.engine.create).not.toHaveBeenCalled();
});

it('enforces Group voice switches on journal reads and writes', async () => {
  const test = setup();
  test.settings.isEnabled.mockResolvedValue(false);
  const read = await request(test.app)
    .get(`/voice/admission/${voiceSessionId}/events`)
    .set('Cookie', 'leaf_bridge=session')
    .expect(403);
  expect(read.body.error_code).toBe('VOICE_GROUP_DISABLED');
  expect(test.journal.read).not.toHaveBeenCalled();

  const write = await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({
      conversation_id: conversationId,
      events: [
        {
          event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
          event: 'answer.completed',
          timestamp: '2026-10-10T17:24:23.000Z',
          elapsed_ms: 250,
        },
      ],
    })
    .expect(403);
  expect(write.body.error_code).toBe('VOICE_GROUP_DISABLED');
  expect(test.journal.append).not.toHaveBeenCalled();
});

it('does not save to a different room or when persistence fails', async () => {
  const test = setup();
  const body = {
    conversation_id: conversationId,
    events: [
      {
        event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
        event: 'answer.completed',
        timestamp: '2026-10-10T17:24:23.000Z',
        elapsed_ms: 250,
      },
    ],
  };
  await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ ...body, conversation_id: voiceSessionId })
    .expect(403);
  expect(test.journal.append).not.toHaveBeenCalled();
  test.journal.append.mockRejectedValueOnce(new Error('log write failed'));
  const failure = await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send(body)
    .expect(503);
  expect(failure.body.success).toBe(false);
});

it('finishes an event write before a concurrent close can claim the admission', async () => {
  const test = setup();
  let beginAppend!: () => void;
  let releaseAppend!: () => void;
  const appendStarted = new Promise<void>((resolve) => {
    beginAppend = resolve;
  });
  const appendGate = new Promise<void>((resolve) => {
    releaseAppend = resolve;
  });
  test.journal.append.mockImplementationOnce(async () => {
    beginAppend();
    await appendGate;
  });
  const eventRequest = request(test.app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({
      conversation_id: conversationId,
      events: [
        {
          event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
          event: 'answer.completed',
          timestamp: '2026-10-10T17:24:23.000Z',
          elapsed_ms: 250,
        },
      ],
    })
    .then((response) => response);
  await appendStarted;

  const closeRequest = request(test.app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .then((response) => response);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(test.engine.close).not.toHaveBeenCalled();

  releaseAppend();
  const [eventResult, closeResult] = await Promise.all([eventRequest, closeRequest]);
  expect(eventResult.status).toBe(201);
  expect(closeResult.status).toBe(200);
  expect(test.journal.append.mock.invocationCallOrder[0]).toBeLessThan(
    test.engine.close.mock.invocationCallOrder[0],
  );
});

it('allows final journal writes while Engine close is in progress', async () => {
  const test = setup();
  let beginClose!: () => void;
  let releaseClose!: () => void;
  const closeStarted = new Promise<void>((resolve) => {
    beginClose = resolve;
  });
  const closeGate = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  test.engine.close.mockImplementationOnce(async () => {
    beginClose();
    await closeGate;
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const closeRequest = request(test.app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .then((response) => response);
  let closeResult: Awaited<typeof closeRequest>;
  try {
    await waitForSignal(closeStarted, 'Engine close did not start');
    const eventResult = await request(test.app)
      .post(`/voice/admission/${voiceSessionId}/events`)
      .set('Origin', origin)
      .set('Cookie', 'leaf_bridge=session')
      .send({
        conversation_id: conversationId,
        events: [
          {
            event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
            event: 'answer.completed',
            timestamp: '2026-10-10T17:24:23.000Z',
            elapsed_ms: 250,
          },
        ],
      });
    expect(eventResult.status).toBe(201);
    expect(eventResult.body).toEqual({ stored: 1 });
    expect(test.journal.append).toHaveBeenCalledTimes(1);
  } finally {
    releaseClose();
    closeResult = await closeRequest;
  }
  expect(closeResult.status).toBe(200);
});

it('rejects a concurrent join after close is claimed and Engine close is in progress', async () => {
  const test = setup();
  let beginClose!: () => void;
  let releaseClose!: () => void;
  const closeStarted = new Promise<void>((resolve) => {
    beginClose = resolve;
  });
  const closeGate = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  test.engine.close.mockImplementationOnce(async () => {
    beginClose();
    await closeGate;
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const closeRequest = request(test.app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .then((response) => response);
  let closeResult: Awaited<typeof closeRequest>;
  try {
    await waitForSignal(closeStarted, 'Engine close did not start');
    const joinResult = await request(test.app)
      .post(`/voice/admission/${voiceSessionId}/join`)
      .set('Origin', origin)
      .set('Cookie', 'leaf_bridge=session');

    expect(joinResult.status).toBe(409);
    expect(joinResult.body.error_code).toBe('VOICE_ADMISSION_CLOSE_IN_PROGRESS');
    expect(test.engine.join).not.toHaveBeenCalled();
  } finally {
    releaseClose();
    closeResult = await closeRequest;
  }
  expect(closeResult.status).toBe(200);
});

it('finishes an in-flight Engine join before a concurrent close can claim and close', async () => {
  const test = setup();
  const order: string[] = [];
  let joinInProgress = false;
  let beginJoin!: () => void;
  let releaseJoin!: () => void;
  let beginClaimAttempt!: () => void;
  const joinStarted = new Promise<void>((resolve) => {
    beginJoin = resolve;
  });
  const joinGate = new Promise<void>((resolve) => {
    releaseJoin = resolve;
  });
  const claimAttempted = new Promise<void>((resolve) => {
    beginClaimAttempt = resolve;
  });
  const claimCloseImplementation = test.admissions.claimClose.getMockImplementation();
  if (!claimCloseImplementation) throw new Error('Expected claimClose mock implementation');

  test.admissions.claimClose.mockImplementationOnce(async () => {
    beginClaimAttempt();
    return claimCloseImplementation();
  });
  test.engine.join.mockImplementationOnce(async () => {
    joinInProgress = true;
    order.push('engine-join-start');
    beginJoin();
    await joinGate;
    joinInProgress = false;
    order.push('engine-join-complete');
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      server_url: 'ws://127.0.0.1:7880',
      participant_token: 'join-jwt',
      participant_identity: `voice-user-${voiceSessionId}`,
      room_name: `ve-${voiceSessionId}`,
      agent_name: 'leaf-external-voice',
      token_ttl_seconds: 60,
      topic: 'leaf.voice.v1',
      media_ready: false,
      join_allowed: true,
      state: 'connecting',
    };
  });
  test.engine.close.mockImplementationOnce(async () => {
    expect(joinInProgress).toBe(false);
    order.push('engine-close');
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const joinRequest = request(test.app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .then((response) => response);
  let closeRequest: Promise<Awaited<typeof joinRequest>> | undefined;
  let joinResult: Awaited<typeof joinRequest> | undefined;
  let closeResult: Awaited<typeof joinRequest> | undefined;
  try {
    await waitForSignal(joinStarted, 'Engine join did not start');
    closeRequest = request(test.app)
      .post(`/voice/admission/${voiceSessionId}/close`)
      .set('Origin', origin)
      .set('Cookie', 'leaf_bridge=session')
      .then((response) => response);
    await waitForSignal(claimAttempted, 'Close claim attempt did not start');
    expect(test.engine.close).not.toHaveBeenCalled();
  } finally {
    releaseJoin();
    const joinSettled = await Promise.allSettled([joinRequest]);
    if (joinSettled[0].status === 'fulfilled') joinResult = joinSettled[0].value;
    if (closeRequest) {
      const closeSettled = await Promise.allSettled([closeRequest]);
      if (closeSettled[0].status === 'fulfilled') closeResult = closeSettled[0].value;
    }
  }

  expect(joinResult?.status).toBe(200);
  expect(closeResult?.status).toBe(200);
  expect(order).toEqual(['engine-join-start', 'engine-join-complete', 'engine-close']);
});

it('admits an owned Group-bound OpenAI chat with a configured model and no Agent', async () => {
  const { app, getVoiceConversation, canUseOpenAIModel, admissions } = setup();
  getVoiceConversation.mockResolvedValue({ endpoint: 'openAI', model: 'gpt-4o', agentId: null });
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(201);
  expect(canUseOpenAIModel).toHaveBeenCalled();
  expect(admissions.save).toHaveBeenCalledWith(
    owner,
    expect.objectContaining({ agentId: null, endpoint: 'openAI' }),
  );
});

it('rejects an OpenAI model absent from current configuration', async () => {
  const { app, getVoiceConversation, canUseOpenAIModel, admissions } = setup();
  getVoiceConversation.mockResolvedValue({
    endpoint: 'openAI',
    model: 'unconfigured',
    agentId: null,
  });
  canUseOpenAIModel.mockResolvedValue(false);
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(403);
  expect(admissions.save).not.toHaveBeenCalled();
});

it('still requires Agent permission when the server resolves its model', async () => {
  const { app, getVoiceConversation, canUseVoiceAgent, admissions, engine } = setup();
  getVoiceConversation.mockResolvedValue({
    endpoint: 'agents',
    model: 'agent-model',
    agentId: 'agent_verified',
  });
  canUseVoiceAgent.mockResolvedValue(false);
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_AGENT_DENIED');
  expect(engine.create).not.toHaveBeenCalled();
  expect(admissions.save).not.toHaveBeenCalled();
});

it('rejects a missing server-resolved Agent model before admission', async () => {
  const { app, getVoiceConversation, engine } = setup();
  getVoiceConversation.mockResolvedValue({
    endpoint: 'agents',
    model: '',
    agentId: 'agent_verified',
  });
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_MODEL_DENIED');
  expect(engine.create).not.toHaveBeenCalled();
});

beforeEach(() => jest.clearAllMocks());

it('rejects a missing Origin and invalid Group before Engine calls', async () => {
  const { app, engine } = setup();
  expect(
    (
      await request(app).post('/voice/admission').set('Cookie', 'leaf_bridge=session').send({
        groupId: '764',
        conversationId,
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post('/voice/admission')
        .set('Origin', origin)
        .set('Cookie', 'leaf_bridge=session')
        .send({
          groupId: '0',
          conversationId,
        })
    ).status,
  ).toBe(400);
  expect(engine.create).not.toHaveBeenCalled();
});

it('rejects a Group that is not the verified conversation binding', async () => {
  const { app, engine } = setup();
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '765', conversationId });
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_CONVERSATION_GROUP_DENIED');
  expect(engine.create).not.toHaveBeenCalled();
});

it('denies a Group that has not been explicitly enabled', async () => {
  const { app, engine, settings } = setup();
  settings.isEnabled.mockResolvedValue(false);
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_GROUP_DISABLED');
  expect(engine.create).not.toHaveBeenCalled();
});

it('rejects admission when storage is unavailable and permits it after initialization succeeds', async () => {
  const initialize = jest
    .fn()
    .mockRejectedValueOnce(new Error('storage unavailable'))
    .mockResolvedValue(undefined);
  const readiness = createVoiceReadiness(initialize);
  const { app, engine } = setup(true, undefined, false, readiness.ensure);
  const sendAdmission = () =>
    request(app)
      .post('/voice/admission')
      .set('Origin', origin)
      .set('Cookie', 'leaf_bridge=session')
      .send({ groupId: '764', conversationId, request_id: requestId });
  expect((await sendAdmission()).status).toBe(503);
  expect(engine.create).not.toHaveBeenCalled();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 1001);
  try {
    expect((await sendAdmission()).status).toBe(201);
    expect(engine.create).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
    await readiness.stop();
  }
});

it('creates only for a verified conversation and never returns the admission ticket', async () => {
  const { app, engine, admissions } = setup();
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId, request_id: requestId });
  expect(result.status).toBe(201);
  expect(result.body.request_id).toBe(requestId);
  expect(result.body).not.toHaveProperty('admission_ticket');
  expect(result.headers['cache-control']).toBe('no-store');
  expect(admissions.save).toHaveBeenCalledWith(owner, expect.objectContaining({ groupId: '764' }));
  expect(engine.create).toHaveBeenCalledWith(
    expect.objectContaining({
      principal_ref: owner.riverUserId,
      tenant_ref: owner.tenantId,
      context_ref: conversationId,
      browser_origin: origin,
      request_id: requestId,
    }),
  );
  expect(admissions.save).toHaveBeenCalledWith(owner, expect.objectContaining({ requestId }));
});

it('persists a cleanup-only record when admission persistence and compensating close both fail', async () => {
  const { app, engine, admissions } = setup();
  admissions.save.mockRejectedValueOnce(new Error('admission store unavailable'));
  engine.close.mockRejectedValueOnce(new Error('close outcome unavailable'));

  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId })
    .expect(503);

  expect(result.body).toMatchObject({
    success: false,
    error_code: 'VOICE_ADMISSION_COMPENSATION_FAILED',
    write_allowed: false,
  });
  expect(admissions.saveForCleanup).toHaveBeenCalledWith(
    owner,
    expect.objectContaining({ sessionId: voiceSessionId, groupId: '764' }),
  );
});

it('generates a correlation ID for older clients that omit one', async () => {
  const { app, engine } = setup();
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });

  expect(result.status).toBe(201);
  expect(result.body.request_id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(engine.create).toHaveBeenCalledWith(
    expect.objectContaining({ request_id: result.body.request_id }),
  );
});

it('reports an orphaned Engine session if cleanup persistence also fails', async () => {
  const { app, engine, admissions } = setup();
  admissions.save.mockRejectedValueOnce(new Error('admission store unavailable'));
  admissions.saveForCleanup.mockRejectedValueOnce(new Error('cleanup store unavailable'));
  engine.close.mockRejectedValueOnce(new Error('close outcome unavailable'));

  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId })
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_ADMISSION_ORPHANED');
  expect(result.body.write_allowed).toBe(false);
});

it('permits the owner to close after the global voice switch is off', async () => {
  const { app, engine, admissions, settings } = setup();
  settings.isEnabled.mockResolvedValue(false);
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session');
  expect(result.status).toBe(200);
  expect(engine.close).toHaveBeenCalledWith(voiceSessionId);
  expect(admissions.markEngineClosed).toHaveBeenCalledWith(
    owner,
    voiceSessionId,
    'close-claim-token',
  );
  expect(admissions.markClosed).toHaveBeenCalledWith(owner, voiceSessionId, 'close-claim-token');
  expect(engine.close.mock.invocationCallOrder[0]).toBeLessThan(
    admissions.markEngineClosed.mock.invocationCallOrder[0],
  );
  expect(admissions.markEngineClosed.mock.invocationCallOrder[0]).toBeLessThan(
    admissions.markClosed.mock.invocationCallOrder[0],
  );
});

it('uses v2 confirmed room deletion for an explicitly enabled user close', async () => {
  const { app, engine, fencedEngine, admissions } = setup(true, undefined, true);
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  expect(result.body).toMatchObject({
    contract_version: '1',
    state: 'closed',
    voice_session_id: voiceSessionId,
  });
  expect(engine.close).not.toHaveBeenCalled();
  expect(fencedEngine.claim).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'close' }));
  expect(admissions.markClosedForTenant).toHaveBeenCalledTimes(1);
});

it('does not finalize or fall back to v1 if fenced user close fails', async () => {
  const { app, engine, fencedEngine, admissions } = setup(true, undefined, true);
  fencedEngine.close.mockRejectedValueOnce(new Error('remote close failed'));
  await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);
  expect(engine.close).not.toHaveBeenCalled();
  expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('ends an accepted call while retaining pending background reconciliation', async () => {
  const { app, fencedEngine, admissions } = setup(true, undefined, true);
  fencedEngine.close.mockResolvedValueOnce({
    voice_session_id: voiceSessionId,
    request_id: '87654321-4321-4321-8321-abcdefabcdef',
    state: 'closed',
    expires_at: '2026-10-09T10:00:00Z',
    expired: false,
    media_close_state: 'pending',
    media_close_confirmed: false,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-10-09T09:59:00Z',
  } as never);
  const response = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  expect(response.body).toMatchObject({ state: 'closed', cleanup_state: 'pending' });
  expect(admissions.deferAcceptedClose).toHaveBeenCalledTimes(1);
  expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('returns a repeated close only when the Engine confirms the same room was deleted', async () => {
  const { app, engine, fencedEngine } = setup(true, undefined, true);
  await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  fencedEngine.status.mockResolvedValueOnce({
    voice_session_id: voiceSessionId,
    request_id: '87654321-4321-4321-8321-abcdefabcdef',
    state: 'closed',
    expires_at: '2026-10-09T10:00:00Z',
    expired: false,
    owner_epoch: 1,
    media_close_confirmed: true,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-10-09T10:00:00Z',
    replay_safe_after: '2026-10-09T10:01:05Z',
    media_close_confirmed_at: '2026-10-09T10:02:00Z',
    media_room_absent_confirmed_at: '2026-10-09T10:02:00Z',
    worker_close_confirmed_at: '2026-10-09T10:02:00Z',
  } as never);
  const repeated = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  expect(repeated.body.state).toBe('closed');
  await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);
  expect(engine.close).not.toHaveBeenCalled();
});

it('does not assert room closure on a repeated close without a claim', async () => {
  const { app, engine, admissions } = setup();
  await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);
  const repeated = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(repeated.body.error_code).toBe('VOICE_ADMISSION_CLOSE_STATE_UNCONFIRMED');
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(engine.status).not.toHaveBeenCalled();
  expect(admissions.markClosed).toHaveBeenCalledTimes(1);
});

it('does not issue a second Engine close after an uncertain close outcome', async () => {
  const { app, engine, admissions } = setup();
  engine.close.mockRejectedValueOnce(new Error('remote cleanup failed'));
  const failedClose = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);
  expect(failedClose.body).toMatchObject({
    success: false,
    error_code: 'VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN',
    write_allowed: false,
  });
  expect(admissions.markClosed).not.toHaveBeenCalled();
  expect(await admissions.listOpen(owner.tenantId)).toEqual([voiceSessionId]);

  const retry = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(409);
  expect(retry.body.error_code).toBe('VOICE_ADMISSION_CLOSE_IN_PROGRESS');
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(engine.status).not.toHaveBeenCalled();
  expect(admissions.markClosed).not.toHaveBeenCalled();
});

it('returns the service-failure status for admission close persistence errors', async () => {
  const { app, engine, admissions } = setup();
  admissions.claimClose.mockRejectedValueOnce(new FoundationError('VOICE_ADMISSION_CLOSE_FAILED'));

  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_ADMISSION_CLOSE_FAILED');
  expect(engine.close).not.toHaveBeenCalled();
});

it('does not reconcile an uncertain close even when Engine reports closed', async () => {
  const { app, engine, admissions } = setup();
  engine.close.mockImplementationOnce(async () => {
    throw new Error('response lost after Engine closed');
  });
  engine.status.mockImplementationOnce(async () => {
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN');
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(admissions.reconcileClosed).not.toHaveBeenCalled();
  expect(admissions.markClosed).not.toHaveBeenCalled();
});

it('allows concurrent close requests one Engine owner and rejects the duplicate while it is unresolved', async () => {
  const { app, engine, admissions } = setup();
  let resolveClose!: () => void;
  let reachedClose!: () => void;
  const closeReached = new Promise<void>((resolve) => {
    reachedClose = resolve;
  });
  const closeGate = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  engine.close.mockImplementationOnce(async () => {
    reachedClose();
    await closeGate;
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const firstClose = request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200)
    .then((response) => response);
  await closeReached;
  const duplicate = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(409);
  expect(duplicate.body.error_code).toBe('VOICE_ADMISSION_CLOSE_IN_PROGRESS');
  expect(engine.close).toHaveBeenCalledTimes(1);
  resolveClose();
  await firstClose;
  expect(admissions.markClosed).toHaveBeenCalledTimes(1);
});

it('does not let a busy second caller reconcile the first caller claim', async () => {
  const { app, engine, admissions } = setup();
  let resolveClose!: () => void;
  let reachedClose!: () => void;
  const closeReached = new Promise<void>((resolve) => {
    reachedClose = resolve;
  });
  const closeGate = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  engine.close.mockImplementationOnce(async () => {
    reachedClose();
    await closeGate;
    return {
      contract_version: '1',
      voice_session_id: voiceSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: 'closed',
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false,
      join_allowed: false,
    };
  });

  const firstClose = request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .then((response) => response);
  await closeReached;
  engine.status.mockResolvedValueOnce({
    contract_version: '1',
    voice_session_id: voiceSessionId,
    request_id: '87654321-4321-4321-8321-abcdefabcdef',
    state: 'closed',
    expires_at: '2026-10-09T10:00:00Z',
    expired: false,
    media_ready: false,
    join_allowed: false,
  });
  const secondClose = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(409);
  expect(secondClose.body.error_code).toBe('VOICE_ADMISSION_CLOSE_IN_PROGRESS');
  expect(admissions.reconcileClosed).not.toHaveBeenCalled();

  resolveClose();
  expect((await firstClose).status).toBe(200);
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(admissions.markEngineClosed).toHaveBeenCalledTimes(1);
  expect(admissions.markClosed).toHaveBeenCalledTimes(1);
});

it('blocks joining if the actual conversation model has changed', async () => {
  const { app, engine, getVoiceConversation } = setup();
  getVoiceConversation.mockResolvedValue({
    endpoint: 'agents',
    model: 'gpt-4.1',
    agentId: 'agent_verified',
  });
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session');
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_CONVERSATION_CHANGED');
  expect(engine.join).not.toHaveBeenCalled();
});

it('joins an open admission and returns its conversation context', async () => {
  const { app, engine, settings, transactionClient } = setup();
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(200);

  expect(engine.join).toHaveBeenCalledWith(voiceSessionId);
  expect(settings.isEnabled).toHaveBeenCalledWith(owner.tenantId, '764', transactionClient);
  expect(result.body).toMatchObject({
    participant_token: 'join-jwt',
    context_ref: conversationId,
  });
});

it('closes an Engine join when its admission transaction commit fails', async () => {
  const test = setup();
  test.setOpenAdmissionCommitFailure(new Error('COMMIT rejected'));

  const result = await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body).toEqual({
    success: false,
    error_code: 'VOICE_SERVICE_UNAVAILABLE',
    write_allowed: false,
  });
  expect(result.body).not.toHaveProperty('participant_token');
  expect(test.engine.join).toHaveBeenCalledWith(voiceSessionId);
  expect(test.admissions.claimClose).toHaveBeenCalledWith(owner, voiceSessionId);
  expect(test.engine.close).toHaveBeenCalledWith(voiceSessionId);
  expect(test.admissions.markEngineClosed).toHaveBeenCalledWith(
    owner,
    voiceSessionId,
    'close-claim-token',
  );
  expect(test.admissions.markClosed).toHaveBeenCalledWith(
    owner,
    voiceSessionId,
    'close-claim-token',
  );
  expect(test.engine.join.mock.invocationCallOrder[0]).toBeLessThan(
    test.admissions.claimClose.mock.invocationCallOrder[0],
  );
  expect(test.admissions.claimClose.mock.invocationCallOrder[0]).toBeLessThan(
    test.engine.close.mock.invocationCallOrder[0],
  );
  expect(test.engine.close.mock.invocationCallOrder[0]).toBeLessThan(
    test.admissions.markEngineClosed.mock.invocationCallOrder[0],
  );
  expect(test.admissions.markEngineClosed.mock.invocationCallOrder[0]).toBeLessThan(
    test.admissions.markClosed.mock.invocationCallOrder[0],
  );
});

it('fails closed when a join commit error cannot be compensated with a confirmed Engine close', async () => {
  const test = setup();
  test.setOpenAdmissionCommitFailure(new Error('COMMIT rejected'));
  test.engine.close.mockRejectedValueOnce(new Error('Engine close outcome unavailable'));

  const result = await request(test.app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body).toEqual({
    success: false,
    error_code: 'VOICE_ADMISSION_CLOSE_OUTCOME_UNKNOWN',
    write_allowed: false,
  });
  expect(result.body).not.toHaveProperty('participant_token');
  expect(test.engine.status).not.toHaveBeenCalled();
  expect(test.admissions.markEngineClosed).not.toHaveBeenCalled();
  expect(test.admissions.markClosed).not.toHaveBeenCalled();
  expect(test.admissions.reconcileClosed).not.toHaveBeenCalled();
});

it('rechecks the Group voice switch after waiting for the admission lock', async () => {
  await expect(
    expectJoinDeniedAfterAuthorizationRevocation(
      (test) => test.settings.isEnabled.mockResolvedValue(false),
      'VOICE_GROUP_DISABLED',
    ),
  ).resolves.toBeUndefined();
});

it('rechecks Agent permission after waiting for the admission lock', async () => {
  await expect(
    expectJoinDeniedAfterAuthorizationRevocation(
      (test) => test.canUseVoiceAgent.mockResolvedValue(false),
      'VOICE_AGENT_DENIED',
    ),
  ).resolves.toBeUndefined();
});

it('blocks joining a cleanup-pending admission', async () => {
  const { app, admissions, engine } = setup();
  admissions.get.mockResolvedValueOnce({
    sessionId: voiceSessionId,
    requestId: '87654321-4321-4321-8321-abcdefabcdef',
    conversationId,
    groupId: '764',
    agentId: 'agent_verified',
    endpoint: 'agents',
    model: 'gpt-4o',
    expiresAt: '2026-10-09T10:00:00Z',
    closedAt: null,
    cleanupPendingAt: new Date(),
  });
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session');

  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('VOICE_ADMISSION_CLEANUP_PENDING');
  expect(engine.join).not.toHaveBeenCalled();
});

it('rejects noncanonical voice session IDs before reading a binding', async () => {
  const { app, admissions, engine } = setup();
  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId.toUpperCase()}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session');
  expect(result.status).toBe(400);
  expect(result.body.error_code).toBe('VOICE_SESSION_ID_INVALID');
  expect(admissions.get).not.toHaveBeenCalled();
  expect(engine.join).not.toHaveBeenCalled();
});

it('reports Engine failures as unavailable without claiming admission success', async () => {
  const { app, engine, admissions, reportFailure } = setup();
  engine.capabilities.mockRejectedValue(new Error('upstream private detail'));
  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId, request_id: requestId });
  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'VOICE_SERVICE_UNAVAILABLE',
    write_allowed: false,
  });
  expect(JSON.stringify(result.body)).not.toContain('upstream private detail');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'engine-capabilities',
      request_id: requestId,
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('upstream private detail');
  expect(admissions.save).not.toHaveBeenCalled();
});

it('records the admission configuration phase without exposing thrown details', async () => {
  const { app, credentials, reportFailure } = setup();
  credentials.client.mockRejectedValue(new Error('private service credential detail'));

  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId, request_id: requestId })
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_SERVICE_UNAVAILABLE');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'engine-configuration',
      request_id: requestId,
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(
    'private service credential detail',
  );
});

it('records the failed journal persistence phase without exposing its error message', async () => {
  const { app, journal, reportFailure } = setup();
  journal.append.mockRejectedValueOnce(new Error('private journal storage detail'));
  const event = {
    event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
    event: 'room.join_failed',
    timestamp: '2026-10-10T17:24:23.000Z',
    elapsed_ms: 250,
  };

  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/events`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ conversation_id: conversationId, events: [event] })
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_SERVICE_UNAVAILABLE');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'journal-write-persist',
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('private journal storage detail');
});

it('records the Engine join phase without exposing its error message', async () => {
  const { app, engine, reportFailure } = setup();
  engine.join.mockRejectedValueOnce(new Error('private Engine join detail'));

  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/join`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_SERVICE_UNAVAILABLE');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'admission-join-engine-request',
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('private Engine join detail');
});

it('records Engine status failures at the status phase without exposing details', async () => {
  const { app, engine, reportFailure } = setup();
  engine.status.mockRejectedValueOnce(new Error('private Engine status detail'));

  const result = await request(app)
    .get(`/voice/admission/${voiceSessionId}`)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_SERVICE_UNAVAILABLE');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'admission-status-engine-read',
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('private Engine status detail');
});

it('records close persistence failures at the failing persistence phase', async () => {
  const { app, admissions, reportFailure } = setup();
  admissions.markClosed.mockRejectedValueOnce(new Error('private close persistence detail'));

  const result = await request(app)
    .post(`/voice/admission/${voiceSessionId}/close`)
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .expect(503);

  expect(result.body.error_code).toBe('VOICE_SERVICE_UNAVAILABLE');
  expect(reportFailure).toHaveBeenCalledWith(
    'VOICE_SERVICE_UNAVAILABLE',
    expect.objectContaining({
      subsystem: 'voice',
      phase: 'admission-close-admission-persist',
      duration_ms: expect.any(Number),
      error_type: 'Error',
    }),
  );
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(
    'private close persistence detail',
  );
});

it('reports unavailable Engine media admission as a service failure', async () => {
  const { app, engine, admissions } = setup();
  engine.capabilities.mockResolvedValue({
    contract_version: '1',
    admission_available: true,
    external_answer_supported: true,
    media_ready: false,
    supported_languages: ['en'],
    session_ttl_seconds: 1800,
    media_join_available: false,
    status: 'EXTERNAL_VOICE_WORKER_UNAVAILABLE',
  });

  const result = await request(app)
    .post('/voice/admission')
    .set('Origin', origin)
    .set('Cookie', 'leaf_bridge=session')
    .send({ groupId: '764', conversationId });

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'VOICE_ENGINE_NOT_AVAILABLE',
    write_allowed: false,
  });
  expect(engine.create).not.toHaveBeenCalled();
  expect(admissions.save).not.toHaveBeenCalled();
});
