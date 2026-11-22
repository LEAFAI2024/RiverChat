import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes, randomUUID } from 'node:crypto';
import { cleanupFencedAdmissions } from './fenced-cleanup';
import { createFencedEngineClient } from './fencing';
import { createEngineClient } from './client';

const python = process.env.VOICE_ENGINE_BRIDGE_PYTHON;
const root = process.env.VOICE_ENGINE_BRIDGE_ROOT;
const suite = python && root ? describe : describe.skip;

suite('Engine Django Client bridge (no network or paid services)', () => {
  it('runs v1 creation, v2 ownership, fenced join, failed close and retry', async () => {
    const key = `fixture${randomBytes(8).toString('hex')}.${randomBytes(24).toString('hex')}`;
    const child = spawn(python!, [join(root!, 'registry', 'test_client_jsonl_bridge.py')], {
      cwd: root,
      env: { ...process.env, VOICE_ENGINE_FIXTURE_KEY: key },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    const iterator = lines[Symbol.asyncIterator]();
    let failClose = false;
    const next = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([
          iterator.next(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('VOICE_ENGINE_FIXTURE_TIMEOUT')), 10000);
          }),
        ]);
        if (value.done) throw new Error('VOICE_ENGINE_FIXTURE_EXITED');
        return JSON.parse(value.value) as { ready?: boolean; status?: number; body?: object };
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      expect((await next()).ready).toBe(true);
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        const headers = new Headers(init?.headers);
        child.stdin.write(
          `${JSON.stringify({
            method: init?.method ?? 'GET',
            path,
            authorization: headers.get('authorization'),
            ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
            ...(path.endsWith('/close') && failClose ? { fixture_media_close: 'failure' } : {}),
          })}\n`,
        );
        const result = await next();
        return new Response(JSON.stringify(result.body), {
          status: result.status,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      const config = { baseUrl: 'http://127.0.0.1:3210', serviceKey: key, timeoutMs: 5000 };
      const legacy = createEngineClient(config);
      const fenced = createFencedEngineClient(config);
      const requestId = randomUUID();
      expect((await fenced.capabilities()).owner_epoch_supported).toBe(true);
      const created = await legacy.create({
        contract_version: '1',
        request_id: requestId,
        principal_ref: 'fixture-user',
        tenant_ref: 'fixture-tenant',
        context_ref: 'fixture-context',
        browser_origin: 'https://fixture.example.test',
        language: 'en',
      });
      const sessionId = created.voice_session_id;
      expect((await fenced.status('fixture-tenant', sessionId, requestId)).owner_epoch).toBe(0);
      const sessionClaim = randomUUID();
      expect(
        (
          await fenced.claim({
            tenantId: 'fixture-tenant',
            sessionId,
            requestId,
            claimId: sessionClaim,
            expectedEpoch: 0,
            purpose: 'session',
          })
        ).owner_epoch,
      ).toBe(1);
      expect((await fenced.join('fixture-tenant', sessionId, 1)).room_name).toBe(`ve-${sessionId}`);
      await expect(legacy.close(sessionId)).rejects.toThrow(
        'VOICE_ENGINE_HTTP_409:OWNER_FENCING_REQUIRED',
      );
      const closeClaim = randomUUID();
      expect(
        (
          await fenced.claim({
            tenantId: 'fixture-tenant',
            sessionId,
            requestId,
            claimId: closeClaim,
            expectedEpoch: 1,
            purpose: 'close',
          })
        ).owner_epoch,
      ).toBe(2);
      failClose = true;
      await expect(fenced.close('fixture-tenant', sessionId, 2, requestId)).rejects.toThrow(
        'VOICE_ENGINE_HTTP_503:VOICE_ROOM_CLOSE_FAILED',
      );
      expect((await fenced.status('fixture-tenant', sessionId, requestId)).media_close_state).toBe(
        'pending',
      );
      failClose = false;
      expect(
        (await fenced.close('fixture-tenant', sessionId, 2, requestId)).media_close_state,
      ).toBe('confirmed');
      await expect(fenced.status('wrong-tenant', sessionId, requestId)).rejects.toThrow(
        'VOICE_ENGINE_RESPONSE_BINDING_INVALID',
      );

      const cleanupRequestId = randomUUID();
      const cleanupSession = await legacy.create({
        contract_version: '1',
        request_id: cleanupRequestId,
        principal_ref: 'fixture-user',
        tenant_ref: 'fixture-tenant',
        context_ref: 'fixture-context',
        browser_origin: 'https://fixture.example.test',
        language: 'en',
      });
      const firstToken = randomUUID();
      const secondToken = randomUUID();
      const admissions = {
        listCleanupDue: jest.fn(async () => [cleanupSession.voice_session_id]),
        claimCleanup: jest
          .fn()
          .mockResolvedValueOnce({ state: 'claimed', token: firstToken })
          .mockResolvedValueOnce({ state: 'claimed', token: secondToken }),
        ownsCleanupClaim: jest.fn(async () => true),
        getClaimedRequestId: jest.fn(async () => cleanupRequestId),
        markEngineClosedForTenant: jest.fn(async () => undefined),
        markClosedForTenant: jest.fn(async () => undefined),
      };
      const reportFailure = jest.fn();
      failClose = true;
      await cleanupFencedAdmissions({
        tenantId: 'fixture-tenant',
        admissions,
        engine: fenced,
        reportFailure,
      });
      expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
      expect(reportFailure).toHaveBeenCalledWith('VOICE_CLEANUP_UNCONFIRMED');
      expect(
        (await fenced.status('fixture-tenant', cleanupSession.voice_session_id, cleanupRequestId))
          .media_close_state,
      ).toBe('pending');
      failClose = false;
      await cleanupFencedAdmissions({
        tenantId: 'fixture-tenant',
        admissions,
        engine: fenced,
        reportFailure,
      });
      expect(admissions.markClosedForTenant).toHaveBeenCalledWith(
        'fixture-tenant',
        cleanupSession.voice_session_id,
        secondToken,
      );
      await expect(
        fenced.close('fixture-tenant', cleanupSession.voice_session_id, 1, cleanupRequestId),
      ).rejects.toThrow('VOICE_ENGINE_HTTP_409:OWNER_EPOCH_MISMATCH');
    } finally {
      jest.restoreAllMocks();
      child.stdin.end();
      lines.close();
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => child.kill(), 5000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  }, 30000);
});
