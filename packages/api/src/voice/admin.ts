import { Router } from 'express';
import { z } from 'zod';
import type { Response } from 'express';
import type { VoiceAdmissionsStore } from './admissions';
import type { VoiceSettingsStore } from './settings';
import type { VoiceCredentialsStore } from './credentials';
import { FoundationError } from '../leaf/foundation/types';

const settingBody = z.object({ enabled: z.boolean() }).strict();
const groupIdSchema = z.string().regex(/^[1-9]\d*$/);
const engineBody = z
  .object({
    baseUrl: z.string().url().max(2048),
    serviceKey: z.string().min(1).max(4096),
  })
  .strict();

export interface VoiceAdminOptions {
  ready: Promise<void>;
  tenantId: string;
  settings: Pick<VoiceSettingsStore, 'readGlobal' | 'readGroup' | 'setGlobal' | 'setGroup'>;
  credentials: Pick<VoiceCredentialsStore, 'save' | 'client' | 'publicState'>;
  admissions: Pick<
    VoiceAdmissionsStore,
    | 'listOpen'
    | 'claimCloseForTenant'
    | 'markEngineClosedForTenant'
    | 'markClosedForTenant'
    | 'reconcileClosedForTenant'
  >;
  reportFailure: (code: string) => void;
}

class VoiceRevocationError extends Error {
  constructor(readonly failedSessionIds: string[]) {
    super('VOICE_REVOCATION_INCOMPLETE');
  }
}

/** Authentication and administrative capabilities are enforced by the mounting admin router. */
export function createVoiceAdminRouter(options: VoiceAdminOptions): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  async function closeOpen(groupId?: string): Promise<void> {
    const open = await options.admissions.listOpen(options.tenantId, groupId);
    if (open.length === 0) return;
    let engine: Awaited<ReturnType<VoiceAdminOptions['credentials']['client']>>;
    try {
      engine = await options.credentials.client(options.tenantId);
    } catch {
      throw new VoiceRevocationError(open);
    }
    const failedSessionIds: string[] = [];
    for (const sessionId of open) {
      let claim: Awaited<ReturnType<VoiceAdmissionsStore['claimCloseForTenant']>>;
      try {
        claim = await options.admissions.claimCloseForTenant(options.tenantId, sessionId);
      } catch {
        failedSessionIds.push(sessionId);
        continue;
      }

      if (claim.state === 'closed') continue;
      if (claim.state !== 'claimed') {
        try {
          const status = await engine.status(sessionId);
          if (status.state === 'closed') {
            await options.admissions.reconcileClosedForTenant(options.tenantId, sessionId);
            continue;
          }
        } catch {
          // A failed status check is not evidence that the Engine session is closed.
        }
        failedSessionIds.push(sessionId);
        continue;
      }

      try {
        await engine.close(sessionId);
        await options.admissions.markEngineClosedForTenant(
          options.tenantId,
          sessionId,
          claim.token,
        );
        await options.admissions.markClosedForTenant(options.tenantId, sessionId, claim.token);
      } catch {
        try {
          const status = await engine.status(sessionId);
          if (status.state === 'closed') {
            await options.admissions.reconcileClosedForTenant(options.tenantId, sessionId);
            continue;
          }
        } catch {
          // Preserve the claim: a failed close/status exchange has an unknown outcome.
        }
        failedSessionIds.push(sessionId);
      }
    }
    if (failedSessionIds.length > 0) throw new VoiceRevocationError(failedSessionIds);
  }

  function fail(res: Response, error: unknown, settingDisabled = false): void {
    let code = 'VOICE_SETTINGS_UNAVAILABLE';
    if (settingDisabled) code = 'VOICE_REVOCATION_INCOMPLETE';
    else if (error instanceof FoundationError) code = error.code;
    const failedSessionIds =
      error instanceof VoiceRevocationError ? error.failedSessionIds : undefined;
    options.reportFailure(code);
    let status = 503;
    if (code === 'VOICE_ADMIN_REQUEST_INVALID') status = 400;
    else if (code === 'VOICE_ACTIVE_SESSIONS_BLOCK_CHANGE') status = 409;
    res.status(status).json({
      success: false,
      error_code: code,
      write_allowed: false,
      ...(settingDisabled ? { setting_enabled: false, revocation_complete: false } : {}),
      ...(failedSessionIds ? { failed_session_ids: failedSessionIds } : {}),
    });
  }

  router.get('/engine', async (_req, res) => {
    try {
      await options.ready;
      res.json(await options.credentials.publicState(options.tenantId));
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/engine', async (req, res) => {
    try {
      const parsed = engineBody.safeParse(req.body);
      if (!parsed.success) throw new FoundationError('VOICE_ADMIN_REQUEST_INVALID');
      await options.ready;
      if ((await options.admissions.listOpen(options.tenantId)).length > 0)
        throw new FoundationError('VOICE_ACTIVE_SESSIONS_BLOCK_CHANGE');
      await options.credentials.save(options.tenantId, parsed.data.baseUrl, parsed.data.serviceKey);
      res.json(await options.credentials.publicState(options.tenantId));
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/engine/test', async (_req, res) => {
    try {
      await options.ready;
      const capabilities = await (
        await options.credentials.client(options.tenantId)
      ).capabilities();
      res.json({ connected: true, capabilities });
    } catch (error) {
      fail(res, error);
    }
  });

  router.get('/global', async (_req, res) => {
    try {
      await options.ready;
      res.json({ enabled: await options.settings.readGlobal(options.tenantId) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/global', async (req, res) => {
    let settingDisabled = false;
    try {
      const parsed = settingBody.safeParse(req.body);
      if (!parsed.success) throw new FoundationError('VOICE_ADMIN_REQUEST_INVALID');
      await options.ready;
      await options.settings.setGlobal(options.tenantId, parsed.data.enabled);
      settingDisabled = !parsed.data.enabled;
      if (!parsed.data.enabled) await closeOpen();
      res.json({ enabled: parsed.data.enabled });
    } catch (error) {
      fail(res, error, settingDisabled);
    }
  });

  router.get('/groups/:groupId', async (req, res) => {
    try {
      const groupId = groupIdSchema.safeParse(req.params.groupId);
      if (!groupId.success) throw new FoundationError('VOICE_ADMIN_REQUEST_INVALID');
      await options.ready;
      res.json({
        groupId: groupId.data,
        enabled: await options.settings.readGroup(options.tenantId, groupId.data),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/groups/:groupId', async (req, res) => {
    let settingDisabled = false;
    try {
      const groupId = groupIdSchema.safeParse(req.params.groupId);
      const parsed = settingBody.safeParse(req.body);
      if (!groupId.success || !parsed.success)
        throw new FoundationError('VOICE_ADMIN_REQUEST_INVALID');
      await options.ready;
      await options.settings.setGroup(options.tenantId, groupId.data, parsed.data.enabled);
      settingDisabled = !parsed.data.enabled;
      if (!parsed.data.enabled) await closeOpen(groupId.data);
      res.json({ groupId: groupId.data, enabled: parsed.data.enabled });
    } catch (error) {
      fail(res, error, settingDisabled);
    }
  });

  return router;
}
