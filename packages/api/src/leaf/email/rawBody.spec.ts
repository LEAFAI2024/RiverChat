import express from 'express';
import request from 'supertest';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { createPrivateDraftReadBridge } from './draftReadBridge';
import { excludeDraftReadBodyParser } from './rawBody';

const path = '/api/auth/leaf/email/private/drafts/read/redeem';

function createApp() {
  const app = express();
  app.use(excludeDraftReadBodyParser(express.json({ limit: '3mb' })));
  app.post(path, express.raw({ type: 'application/json' }), (req, res) => {
    res.json({ raw: Buffer.isBuffer(req.body) ? req.body.toString('utf8') : null });
  });
  app.use((req, res) => {
    res.json(req.body);
  });
  return app;
}

it('preserves exact JSON bytes on the signed route including a query', async () => {
  const raw = '{ "a" : 1, "text":"hello" }';
  const response = await request(createApp()).post(`${path}?x=1`).type('json').send(raw);
  expect(response.body).toEqual({ raw });
});

it.each([`${path}/other`, `${path}-other`, '/api/auth/leaf/email/private/drafts/redeem'])(
  'continues JSON parsing on %s',
  async (route) => {
    const response = await request(createApp()).post(route).type('json').send('{"a":1}');
    expect(response.body).toEqual({ a: 1 });
  },
);

it('continues JSON parsing for other methods on the same path', async () => {
  const response = await request(createApp()).put(path).type('json').send('{"a":1}');
  expect(response.body).toEqual({ a: 1 });
});

function signedApp() {
  const key = Buffer.alloc(32, 9);
  const consume = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const app = express();
  app.use(excludeDraftReadBodyParser(express.json({ limit: '3mb' })));
  app.use(path, createPrivateDraftReadBridge({ bridgeKey: key, maxBodyBytes: 16384, consume }));
  return { app, consume, key };
}
const bridgeBody = JSON.stringify({
  grant: 'a'.repeat(43),
  sessionHash: 'b'.repeat(64),
  identity: { mailboxId: 'm', mailboxRevision: 1, folder: 'Drafts', uid: 7, uidValidity: 13 },
});
function signedHeaders(key: Buffer, raw: string) {
  const time = String(Math.floor(Date.now() / 1000));
  const hmacKey = Buffer.from(
    hkdfSync('sha256', key, '', 'leaf-email-draft-read-bridge-v1/hmac', 32),
  );
  const digest = createHash('sha256').update(raw).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Roundcube-Bridge-Timestamp': time,
    'X-Roundcube-Bridge-Signature': createHmac('sha256', hmacKey)
      .update(`POST\n${path}\n${time}\n${digest}`)
      .digest('hex'),
  };
}
it('passes original bytes through the parser into the authenticated bridge', async () => {
  const { app, consume, key } = signedApp();
  await request(app).post(path).set(signedHeaders(key, bridgeBody)).send(bridgeBody).expect(204);
  expect(consume).toHaveBeenCalledWith(JSON.parse(bridgeBody));
});
it('rejects changed signed bytes before invoking the consumer', async () => {
  const { app, consume, key } = signedApp();
  await request(app)
    .post(path)
    .set(signedHeaders(key, bridgeBody))
    .send(bridgeBody.replace('Drafts', 'INBOX'))
    .expect(403);
  expect(consume).not.toHaveBeenCalled();
});
it('passes repeated signed requests to the one-use consumer', async () => {
  const { app, consume, key } = signedApp();
  await request(app).post(path).set(signedHeaders(key, bridgeBody)).send(bridgeBody).expect(204);
  await request(app).post(path).set(signedHeaders(key, bridgeBody)).send(bridgeBody).expect(403);
  expect(consume).toHaveBeenCalledTimes(2);
});
