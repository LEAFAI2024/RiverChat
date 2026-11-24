const { configSchema } = require('librechat-data-provider');
const { logger, runAsSystem } = require('@librechat/data-schemas');
const {
  createOpenIMClient,
  createSocialRoomRevocationWorker,
  registerShutdownTask,
} = require('@librechat/api');
const methods = require('~/models');
const { getOpenIMConfig } = require('~/server/services/socialOpenIM');

function startSocialRoomRevocationWorker(appConfig, leafRuntime) {
  const queue = leafRuntime?.socialRoomRevocationQueue;
  if (!queue) return () => undefined;

  const config = configSchema.shape.leafSocialRooms.parse(appConfig?.leafSocialRooms);
  const openIMConfig = getOpenIMConfig();
  const openIM = openIMConfig ? createOpenIMClient(openIMConfig) : undefined;
  if (!openIM) {
    logger.warn(
      '[social-room-revocation] OpenIM is not configured; pending project revocations remain queued.',
    );
  }
  const worker = createSocialRoomRevocationWorker({
    queue,
    db: methods,
    getOpenIMClient: () => openIM,
    reportFailure: ({ errorCode }) =>
      logger.error('[social-room-revocation] background cleanup failed', { errorCode }),
  });
  let inFlight = null;
  let stopping = false;
  const processPending = () => {
    if (stopping || inFlight || !openIM) return inFlight;
    inFlight = runAsSystem(() =>
      worker.process({
        batchSize: config.revocationBatchSize,
        leaseMs: config.revocationClaimLeaseMs,
        pageSize: config.revocationPageSize,
        inviteSettleMs: config.revocationInviteSettleMs,
      }),
    )
      .catch(() => {
        logger.error('[social-room-revocation] worker cycle failed');
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
  const timer = setInterval(processPending, config.revocationSweepIntervalMs);
  timer.unref();
  void processPending();

  const stop = async () => {
    stopping = true;
    clearInterval(timer);
    await inFlight;
  };
  registerShutdownTask('Social room revocation worker', stop, {
    phase: 'pre-drain',
    priority: 15,
  });
  return stop;
}

module.exports = { startSocialRoomRevocationWorker };
