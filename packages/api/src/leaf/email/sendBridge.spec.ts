import express from 'express';
import request from 'supertest';
import { createHmac, hkdfSync } from 'node:crypto';
import { createPrivateEmailSendBridge } from './sendBridge';

const path = '/api/auth/leaf/email/private/send/redeem';
const key = Buffer.alloc(32, 9);
type BridgeRequest = {
  grant: string;
  mimeHash: string;
  sessionHash: string;
  operationId: string;
  envelopeHash: string;
};
const body = {
  grant: 'a'.repeat(50),
  mimeHash: 'b'.repeat(64),
  sessionHash: 'c'.repeat(64),
  operationId: '11111111-1111-4111-8111-111111111111',
  envelopeHash: 'd'.repeat(64),
};

function headers(
  value: BridgeRequest = body,
  timestamp = String(Math.floor(Date.now() / 1000)),
  bridgeKey = key,
) {
  const derived = Buffer.from(
    hkdfSync('sha256', bridgeKey, '', 'leaf-email-send-bridge-v1/hmac', 32),
  );
  const signature = createHmac('sha256', derived)
    .update(
      `POST\n${path}\n${timestamp}\n${value.grant}\n${value.mimeHash}\n${value.sessionHash}\n${value.operationId}\n${value.envelopeHash}`,
    )
    .digest('hex');
  return { 'X-Roundcube-Bridge-Timestamp': timestamp, 'X-Roundcube-Bridge-Signature': signature };
}

function setup() {
  const consume = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const app = express();
  app.use(path, createPrivateEmailSendBridge({ bridgeKey: key, maxBodyBytes: 4096, consume }));
  return { app, consume };
}

it('requires a signed request and does not allow replay after consumption', async () => {
  const { app, consume } = setup();
  await request(app).post(path).send(body).expect(403);
  expect(consume).not.toHaveBeenCalled();
  await request(app).post(path).set(headers()).send(body).expect(204);
  await request(app).post(path).set(headers()).send(body).expect(403);
  expect(consume).toHaveBeenCalledTimes(2);
});

it.each(['operationId', 'envelopeHash', 'mimeHash', 'sessionHash'] as const)(
  'binds %s to the signed request',
  async (field) => {
    const { app, consume } = setup();
    const altered = {
      ...body,
      [field]: field === 'operationId' ? '22222222-2222-4222-8222-222222222222' : 'e'.repeat(64),
    };
    await request(app).post(path).set(headers()).send(altered).expect(403);
    expect(consume).not.toHaveBeenCalled();
  },
);

it('rejects modified body, stale timestamp and another bridge key before consuming', async () => {
  const { app, consume } = setup();
  await request(app)
    .post(path)
    .set(headers())
    .send({ ...body, mimeHash: 'd'.repeat(64) })
    .expect(403);
  await request(app).post(path).set(headers(body, '1000000000')).send(body).expect(403);
  await request(app)
    .post(path)
    .set(headers(body, String(Math.floor(Date.now() / 1000)), Buffer.alloc(32, 2)))
    .send(body)
    .expect(403);
  expect(consume).not.toHaveBeenCalled();
});

it('does not expose internal errors when the authorizer is unavailable', async () => {
  const { app, consume } = setup();
  consume.mockReset().mockRejectedValueOnce(new Error('sensitive upstream details'));
  const response = await request(app).post(path).set(headers()).send(body).expect(503);
  expect(response.body).toEqual({ code: 'EMAIL_SEND_BRIDGE_UNAVAILABLE' });
  expect(response.headers['cache-control']).toContain('no-store');
});

it('hides invalid JSON and oversized request details', async () => {
  const { app, consume } = setup();
  for (const value of ['{"grant":"secret-value"', 'x'.repeat(5000)]) {
    const response = await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .send(value)
      .expect(400);
    expect(response.body).toEqual({ code: 'EMAIL_SEND_BRIDGE_DENIED' });
    expect(response.text).not.toContain('secret-value');
  }
  expect(consume).not.toHaveBeenCalled();
});
