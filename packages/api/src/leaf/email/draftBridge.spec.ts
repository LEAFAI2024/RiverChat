import express from 'express';
import request from 'supertest';
import { createHmac, hkdfSync } from 'node:crypto';
import { createPrivateDraftBridge } from './draftBridge';

const path = '/api/auth/leaf/email/private/drafts/redeem';
const key = Buffer.alloc(32, 9);
type BridgeRequest = {
  grant: string;
  mimeHash: string;
  sessionHash: string;
  operation: 'create' | 'update';
  previous?: { uid: number; uidValidity: number };
};
const body = {
  grant: 'a'.repeat(50),
  mimeHash: 'b'.repeat(64),
  sessionHash: 'c'.repeat(64),
  operation: 'create' as const,
};

function headers(
  value: BridgeRequest = body,
  timestamp = String(Math.floor(Date.now() / 1000)),
  bridgeKey = key,
) {
  const derived = Buffer.from(
    hkdfSync('sha256', bridgeKey, '', 'leaf-email-draft-bridge-v1/hmac', 32),
  );
  const signature = createHmac('sha256', derived)
    .update(
      `POST\n${path}\n${timestamp}\n${value.grant}\n${value.mimeHash}\n${value.sessionHash}\n${value.operation}\n${value.previous ? `${value.previous.uid}:${value.previous.uidValidity}` : '-'}`,
    )
    .digest('hex');
  return { 'X-Roundcube-Bridge-Timestamp': timestamp, 'X-Roundcube-Bridge-Signature': signature };
}

function setup() {
  const consume = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const app = express();
  app.use(path, createPrivateDraftBridge({ bridgeKey: key, maxBodyBytes: 4096, consume }));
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

it('binds update identity to the signed bridge request', async () => {
  const { app, consume } = setup();
  const update = { ...body, operation: 'update' as const, previous: { uid: 7, uidValidity: 42 } };
  await request(app).post(path).set(headers(update)).send(update).expect(204);
  expect(consume).toHaveBeenCalledWith(update.grant, {
    mimeHash: update.mimeHash,
    sessionHash: update.sessionHash,
    operation: 'update',
    previous: update.previous,
  });
  const altered = { ...update, previous: { uid: 7, uidValidity: 43 } };
  await request(app).post(path).set(headers(update)).send(altered).expect(403);
});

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
  expect(response.body).toEqual({ code: 'EMAIL_DRAFT_BRIDGE_UNAVAILABLE' });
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
    expect(response.body).toEqual({ code: 'EMAIL_DRAFT_BRIDGE_DENIED' });
    expect(response.text).not.toContain('secret-value');
  }
  expect(consume).not.toHaveBeenCalled();
});
