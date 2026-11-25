import express from 'express';
import request from 'supertest';
import type { PoolClient } from 'pg';
import type { WhatsAppConnections } from './connection';
import type { WhatsAppOwner } from './types';
import { createWhatsAppConnectionRouter } from './connectionHttp';
import { FoundationError } from '../foundation/types';

const owner: WhatsAppOwner = { tenantId: 'tenant-a', riverUserId: 'holder-a' };
const accountId = '811f6b55-a90d-4f67-9896-735df46a5440';
const client = { query: jest.fn() } as unknown as PoolClient;
const pairingState = {
  accountId,
  phase: 'pairing' as const,
  desiredRunning: true,
  verifiedConnected: false,
  qrCode: 'synthetic-qr',
  qrExpiresAt: '2026-11-02T12:00:00.000Z',
};

describe('WhatsApp private number pairing routes', () => {
  let canPair: boolean;
  let connect: jest.Mock;
  let resumePrivateReceiving: jest.Mock;
  let cancelPairingAccount: jest.Mock;

  function createApp() {
    canPair = false;
    connect = jest.fn(async (_owner, _id, authorize) => {
      await authorize(client);
      return pairingState;
    });
    resumePrivateReceiving = jest.fn(async (_owner, _id, authorize) => {
      await authorize(client);
      return {
        accountId,
        phase: 'connected' as const,
        desiredRunning: true,
        verifiedConnected: true,
      };
    });
    cancelPairingAccount = jest.fn(async (_owner, _id, authorize) => {
      await authorize(client);
      return { ...pairingState, phase: 'stopped', qrCode: undefined, qrExpiresAt: undefined };
    });
    const connections = {
      state: jest.fn(async () => pairingState),
      connect,
      resumePrivateReceiving,
      cancelPairingAccount,
    } as unknown as WhatsAppConnections;
    const router = createWhatsAppConnectionRouter({
      connections,
      allowPersonalAccountCreation: false,
      publicOrigin: 'http://localhost',
      requireAuth: (_req, _res, next) => next(),
      context: async () => owner,
      authorizeWrite: jest.fn(async () => undefined),
      isCompanyAccount: async () => false,
      isPrivateAccount: async () => true,
      canPairPrivateAccount: async () => canPair,
      reportFailure: () => undefined,
    });
    return express().use(express.json()).use(router);
  }

  test('hides a cached QR and rejects pairing when the current holder lacks pairing permission', async () => {
    const app = createApp();

    const state = await request(app).get(`/accounts/${accountId}/connection`).expect(200);
    expect(state.body.connection).not.toHaveProperty('qrCode');
    expect(state.body.connection).not.toHaveProperty('qrExpiresAt');
    const explicitRequestWithoutPermission = await request(app)
      .get(`/accounts/${accountId}/connection?includeQr=true`)
      .expect(200);
    expect(explicitRequestWithoutPermission.body.connection).not.toHaveProperty('qrCode');
    expect(explicitRequestWithoutPermission.body.connection).not.toHaveProperty('qrExpiresAt');

    await request(app)
      .post(`/accounts/${accountId}/connect`)
      .set('origin', 'http://localhost')
      .send({ consent: true })
      .expect(403)
      .expect(({ body }) => expect(body.error_code).toBe('WHATSAPP_COMPANY_PAIRING_DENIED'));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  test('allows the authorized holder to pair and cancel an unfinished QR', async () => {
    const app = createApp();
    canPair = true;

    await request(app)
      .post(`/accounts/${accountId}/connect`)
      .set('origin', 'http://localhost')
      .send({ consent: true })
      .expect(200);
    expect(connect).toHaveBeenCalledTimes(1);

    const requestedQr = await request(app)
      .get(`/accounts/${accountId}/connection?includeQr=true`)
      .expect(200);
    expect(requestedQr.body.connection.qrCode).toBe('synthetic-qr');
    expect(requestedQr.body.connection.qrExpiresAt).toBe(pairingState.qrExpiresAt);

    canPair = false;
    await request(app)
      .post(`/accounts/${accountId}/cancel-pairing`)
      .set('origin', 'http://localhost')
      .send({})
      .expect(403)
      .expect(({ body }) => expect(body.error_code).toBe('WHATSAPP_COMPANY_PAIRING_DENIED'));

    canPair = true;
    await request(app)
      .post(`/accounts/${accountId}/cancel-pairing`)
      .set('origin', 'http://localhost')
      .send({})
      .expect(200);
    expect(cancelPairingAccount).toHaveBeenCalledTimes(2);
  });

  test('resumes an existing private connection without pairing permission or QR', async () => {
    const app = createApp();
    const response = await request(app)
      .post(`/accounts/${accountId}/resume`)
      .set('origin', 'http://localhost')
      .send({})
      .expect(200);
    expect(response.body.connection).toMatchObject({
      accountId,
      phase: 'connected',
      verifiedConnected: true,
    });
    expect(response.body.connection).not.toHaveProperty('qrCode');
    expect(response.body.connection).not.toHaveProperty('qrExpiresAt');
    expect(resumePrivateReceiving).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });

  test('reports a missing paired session without starting QR pairing', async () => {
    const app = createApp();
    resumePrivateReceiving.mockRejectedValueOnce(
      new FoundationError('WHATSAPP_CONNECTION_AUTH_REQUIRED'),
    );
    const response = await request(app)
      .post(`/accounts/${accountId}/resume`)
      .set('origin', 'http://localhost')
      .send({})
      .expect(409);
    expect(response.body.error_code).toBe('WHATSAPP_CONNECTION_AUTH_REQUIRED');
    expect(response.body).not.toHaveProperty('connection.qrCode');
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('WhatsApp status diagnostics', () => {
  test('records non-green states, errors, recovery, and queued browser observations', async () => {
    const reportWhatsAppStatus = jest.fn();
    const connections = {
      state: jest
        .fn()
        .mockRejectedValueOnce(new FoundationError('WHATSAPP_DB_UNAVAILABLE'))
        .mockResolvedValueOnce({
          accountId,
          phase: 'error',
          desiredRunning: true,
          verifiedConnected: false,
          errorCode: 'WHATSAPP_RECEIVER_UNAVAILABLE',
        })
        .mockResolvedValueOnce({
          accountId,
          phase: 'connected',
          desiredRunning: true,
          verifiedConnected: true,
        }),
    } as unknown as WhatsAppConnections;
    const app = express()
      .use(express.json())
      .use(
        createWhatsAppConnectionRouter({
          connections,
          allowPersonalAccountCreation: false,
          publicOrigin: 'http://localhost',
          requireAuth: (_req, _res, next) => next(),
          context: async () => owner,
          authorizeWrite: jest.fn(async () => undefined),
          isCompanyAccount: async () => false,
          isPrivateAccount: async () => true,
          canPairPrivateAccount: async () => false,
          reportFailure: () => undefined,
          reportWhatsAppStatus,
        }),
      );

    await request(app).get(`/accounts/${accountId}/connection`).expect(503);
    await request(app).get(`/accounts/${accountId}/connection`).expect(200);
    await request(app).get(`/accounts/${accountId}/connection`).expect(200);
    expect(reportWhatsAppStatus.mock.calls.map(([event]) => event.status)).toEqual([
      'unavailable',
      'error',
      'connected',
    ]);
    expect(reportWhatsAppStatus.mock.calls[0][0].errorCode).toBe('WHATSAPP_DB_UNAVAILABLE');

    await request(app)
      .post('/status-observations')
      .set('origin', 'http://localhost')
      .send({
        observationId: '8ea2e119-79cf-4b7c-b975-0e9b847ffb8d',
        surface: 'connection',
        status: 'unavailable',
        failureClass: 'http',
        observedAt: '2026-11-26T02:00:00.000Z',
        accountId,
        httpStatus: 503,
        errorCode: 'WHATSAPP_CONNECTION_FAILED',
      })
      .expect(200);
    await request(app)
      .post('/status-observations')
      .set('origin', 'http://localhost')
      .send({
        observationId: '9849e78b-6d57-47c0-a81a-a0a775ed9801',
        surface: 'connection',
        status: 'recovered',
        observedAt: '2026-11-26T02:01:00.000Z',
        accountId,
      })
      .expect(200);
    expect(reportWhatsAppStatus.mock.calls.map(([event]) => event.status)).toEqual([
      'unavailable',
      'error',
      'connected',
      'unavailable',
      'recovered',
    ]);
    expect(reportWhatsAppStatus.mock.calls[3][0]).not.toHaveProperty('accountId');
    expect(reportWhatsAppStatus.mock.calls[3][0]).toHaveProperty('accountRef');
  });

  test('still accepts a failure report when the WhatsApp state registry is unavailable', async () => {
    const reportWhatsAppStatus = jest.fn();
    const app = express()
      .use(express.json())
      .use(
        createWhatsAppConnectionRouter({
          connections: {
            state: jest.fn().mockRejectedValue(new FoundationError('WHATSAPP_DB_UNAVAILABLE')),
          } as unknown as WhatsAppConnections,
          allowPersonalAccountCreation: false,
          publicOrigin: 'http://localhost',
          requireAuth: (_req, _res, next) => next(),
          context: async () => owner,
          authorizeWrite: jest.fn(async () => undefined),
          isCompanyAccount: async () => false,
          isPrivateAccount: async () => true,
          canPairPrivateAccount: async () => false,
          reportFailure: () => undefined,
          reportWhatsAppStatus,
        }),
      );

    await request(app)
      .post('/status-observations')
      .set('origin', 'http://localhost')
      .send({
        observationId: 'a2d01cb4-46f1-456f-ab2e-122125340b11',
        surface: 'connection',
        status: 'unavailable',
        failureClass: 'network',
        observedAt: '2026-11-26T02:00:00.000Z',
        accountId,
      })
      .expect(200);
    expect(reportWhatsAppStatus).toHaveBeenCalledTimes(1);
    expect(reportWhatsAppStatus.mock.calls[0][0].status).toBe('unavailable');
  });
});
