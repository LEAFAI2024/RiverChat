import type { VoiceCredentialsStore } from './credentials';
import type { createFencedEngineClient } from './fencing';
import type { VoiceAdmissionsStore } from './admissions';

type Admissions = Pick<
  VoiceAdmissionsStore,
  | 'listCleanupDue'
  | 'claimCleanup'
  | 'ownsCleanupClaim'
  | 'getClaimedRequestId'
  | 'markEngineClosedForTenant'
  | 'markClosedForTenant'
>;
type CloseAdmissions = Pick<
  Admissions,
  'ownsCleanupClaim' | 'getClaimedRequestId' | 'markEngineClosedForTenant' | 'markClosedForTenant'
>;

/** Close one locally claimed session. A confirmed Engine receipt is required. */
export async function closeFencedClaim(options: {
  tenantId: string;
  sessionId: string;
  token: string;
  admissions: CloseAdmissions;
  engine: ReturnType<typeof createFencedEngineClient>;
}) {
  const { tenantId, sessionId, token, admissions, engine } = options;
  const requireClaim = async () => {
    if (!(await admissions.ownsCleanupClaim(tenantId, sessionId, token)))
      throw new Error('VOICE_CLEANUP_CLAIM_LOST');
  };
  await requireClaim();
  const requestId = await admissions.getClaimedRequestId(tenantId, sessionId, token);
  await requireClaim();
  let status = await engine.status(tenantId, sessionId, requestId);
  if (!status.media_close_confirmed) {
    await requireClaim();
    status = await engine.claim({
      tenantId,
      sessionId,
      requestId,
      claimId: token,
      expectedEpoch: status.owner_epoch,
      purpose: 'close',
    });
    await requireClaim();
    if (!status.media_close_confirmed)
      status = await engine.close(tenantId, sessionId, status.owner_epoch, requestId);
  }
  await admissions.markEngineClosedForTenant(tenantId, sessionId, token);
  await admissions.markClosedForTenant(tenantId, sessionId, token);
  return status;
}

/** Disabled by default; a v2 failure must never fall back to unfenced cleanup. */
export async function runConfiguredFencedCleanup(options: {
  enabled: boolean;
  tenantId: string;
  admissions: Admissions;
  credentials: Pick<VoiceCredentialsStore, 'fencedClient'>;
  reportFailure: (code: string) => void;
}): Promise<void> {
  if (!options.enabled) return;
  const sessions = await options.admissions.listCleanupDue(options.tenantId);
  if (sessions.length === 0) return;
  const engine = await options.credentials.fencedClient(options.tenantId);
  await engine.capabilities();
  await cleanupFencedAdmissions({
    tenantId: options.tenantId,
    admissions: options.admissions,
    engine,
    sessions,
    reportFailure: options.reportFailure,
  });
}

/** Opt-in v2 cleanup; callers must choose a tenant and a verified v2 Engine. */
export async function cleanupFencedAdmissions(options: {
  tenantId: string;
  admissions: Admissions;
  engine: ReturnType<typeof createFencedEngineClient>;
  sessions?: string[];
  reportFailure: (code: string) => void;
}): Promise<void> {
  const { tenantId, admissions, engine, reportFailure } = options;
  const sessions = options.sessions ?? (await admissions.listCleanupDue(tenantId));
  for (const sessionId of sessions) {
    try {
      const claim = await admissions.claimCleanup(tenantId, sessionId);
      if (claim.state !== 'claimed') continue;
      await closeFencedClaim({ tenantId, sessionId, token: claim.token, admissions, engine });
    } catch {
      reportFailure('VOICE_CLEANUP_UNCONFIRMED');
    }
  }
}
