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
  | 'deferAcceptedClose'
>;
type CloseAdmissions = Pick<
  Admissions,
  | 'ownsCleanupClaim'
  | 'getClaimedRequestId'
  | 'markEngineClosedForTenant'
  | 'markClosedForTenant'
  | 'deferAcceptedClose'
>;
type ReconciliationAdmissions = Pick<
  VoiceAdmissionsStore,
  | 'listExpiredReconciliationCandidates'
  | 'claimExpiredReconciliation'
  | 'releaseExpiredReconciliationClaim'
  | 'ownsCleanupClaim'
  | 'markEngineClosedForTenant'
  | 'markClosedForTenant'
>;

export function isReplaySafeConfirmation(
  status: Awaited<ReturnType<ReturnType<typeof createFencedEngineClient>['status']>>,
): boolean {
  if (
    status.state !== 'closed' ||
    !status.media_close_confirmed ||
    status.server_close_accepted !== true ||
    !status.media_room_delete_accepted_at ||
    !status.expires_at ||
    !status.replay_safe_after ||
    !status.media_close_confirmed_at ||
    !status.media_room_absent_confirmed_at ||
    !status.worker_close_confirmed_at
  )
    return false;
  const deadline = Date.parse(status.replay_safe_after);
  if (!Number.isFinite(deadline) || deadline < Date.parse(status.expires_at) + 65_000) return false;
  return [
    status.media_close_confirmed_at,
    status.media_room_absent_confirmed_at,
    status.worker_close_confirmed_at,
  ].every((timestamp) => Date.parse(timestamp) >= deadline);
}

export async function reconcileExpiredAdmissions(options: {
  tenantId: string;
  admissions: ReconciliationAdmissions;
  engine: Pick<ReturnType<typeof createFencedEngineClient>, 'status'>;
  candidates: Array<{ sessionId: string; requestId: string }>;
  reportFailure: (code: string) => void;
}): Promise<void> {
  const { tenantId, admissions, engine, candidates, reportFailure } = options;
  const confirmed = isReplaySafeConfirmation;
  for (const { sessionId, requestId } of candidates) {
    let token: string | undefined;
    let finished = false;
    try {
      if (!confirmed(await engine.status(tenantId, sessionId, requestId))) continue;
      const claim = await admissions.claimExpiredReconciliation(tenantId, sessionId, requestId);
      if (claim.state !== 'claimed') continue;
      token = claim.token;
      if (!(await admissions.ownsCleanupClaim(tenantId, sessionId, token)))
        throw new Error('VOICE_CLEANUP_CLAIM_LOST');
      if (!confirmed(await engine.status(tenantId, sessionId, requestId))) continue;
      if (!(await admissions.ownsCleanupClaim(tenantId, sessionId, token)))
        throw new Error('VOICE_CLEANUP_CLAIM_LOST');
      await admissions.markEngineClosedForTenant(tenantId, sessionId, token);
      await admissions.markClosedForTenant(tenantId, sessionId, token);
      finished = true;
    } catch {
      reportFailure('VOICE_RECONCILIATION_UNCONFIRMED');
    } finally {
      if (token && !finished) {
        try {
          await admissions.releaseExpiredReconciliationClaim(tenantId, sessionId, token);
        } catch {
          reportFailure('VOICE_RECONCILIATION_CLAIM_RELEASE_FAILED');
        }
      }
    }
  }
}

/** Keep an accepted close pending until replay-safe Engine evidence is confirmed. */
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
  if (!isReplaySafeConfirmation(status)) {
    if (status.media_close_confirmed) throw new Error('VOICE_ENGINE_CLOSE_UNCONFIRMED');
    if (!(status.state === 'closed' && status.owner_purpose === 'close' && status.owner_claim_id)) {
      await requireClaim();
      status = await engine.claim({
        tenantId,
        sessionId,
        requestId,
        claimId: token,
        expectedEpoch: status.owner_epoch,
        purpose: 'close',
      });
    }
    if (!status.media_close_confirmed && !status.server_close_accepted) {
      await requireClaim();
      try {
        status = await engine.close(tenantId, sessionId, status.owner_epoch, requestId);
      } catch (error) {
        await requireClaim();
        const observed = await engine.status(tenantId, sessionId, requestId);
        if (
          observed.owner_epoch !== status.owner_epoch ||
          observed.owner_claim_id !== status.owner_claim_id ||
          observed.owner_purpose !== 'close' ||
          observed.state !== 'closed' ||
          observed.server_close_accepted !== true ||
          !observed.media_room_delete_accepted_at
        )
          throw error;
        status = observed;
      }
    }
  }
  if (!isReplaySafeConfirmation(status)) {
    if (
      status.state !== 'closed' ||
      status.server_close_accepted !== true ||
      !status.media_room_delete_accepted_at
    )
      throw new Error('VOICE_ENGINE_CLOSE_UNCONFIRMED');
    await requireClaim();
    await admissions.deferAcceptedClose(tenantId, sessionId, token);
    return status;
  }
  await admissions.markEngineClosedForTenant(tenantId, sessionId, token);
  await admissions.markClosedForTenant(tenantId, sessionId, token);
  return status;
}

/** Disabled by default; a v2 failure must never fall back to unfenced cleanup. */
export async function runConfiguredFencedCleanup(options: {
  enabled: boolean;
  tenantId: string;
  admissions: Admissions & ReconciliationAdmissions;
  credentials: Pick<VoiceCredentialsStore, 'fencedClient'>;
  reportFailure: (code: string) => void;
}): Promise<void> {
  if (!options.enabled) return;
  const sessions = await options.admissions.listCleanupDue(options.tenantId);
  const candidates = await options.admissions.listExpiredReconciliationCandidates(options.tenantId);
  if (sessions.length === 0 && candidates.length === 0) return;
  const engine = await options.credentials.fencedClient(options.tenantId);
  await engine.capabilities();
  await cleanupFencedAdmissions({
    tenantId: options.tenantId,
    admissions: options.admissions,
    engine,
    sessions,
    reportFailure: options.reportFailure,
  });
  await reconcileExpiredAdmissions({
    tenantId: options.tenantId,
    admissions: options.admissions,
    engine,
    candidates,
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
