import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createVoiceHandoffStaticMiddleware } from './static';

describe('Voice handoff static bundle', () => {
  let root: string;
  let app: express.Express;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'voice-handoff-static-'));
    await mkdir(path.join(root, 'voice-engine'), { recursive: true });
    await mkdir(path.join(root, '_next', 'static'), { recursive: true });
    await writeFile(path.join(root, 'voice-engine', 'index.html'), '<main>voice child</main>');
    await writeFile(path.join(root, '_next', 'static', 'child.js'), 'window.voiceChild = true;');
    app = express();
    app.use('/voice-handoff', createVoiceHandoffStaticMiddleware(root));
    app.use((_req, res) => {
      res.status(200).send('<main>parent SPA</main>');
    });
    // Match the production ErrorController's handling of plain static errors.
    app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).send('An unknown error occurred.');
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('serves packaged files and fails closed for missing child files before the SPA fallback', async () => {
    const index = await request(app).get('/voice-handoff/voice-engine/index.html');
    expect(index.status).toBe(200);
    expect(index.text).toContain('voice child');

    const asset = await request(app).get('/voice-handoff/_next/static/child.js');
    expect(asset.status).toBe(200);
    expect(asset.text).toContain('voiceChild');

    expect((await request(app).get('/voice-handoff/voice-engine/missing.html')).status).toBe(404);
    expect((await request(app).get('/voice-handoff/_next/static/missing.js')).status).toBe(404);
    expect((await request(app).post('/voice-handoff/voice-engine/index.html')).status).toBe(404);
  });
});
