const createUserBanLookup = ({ isEnabled, getBanCacheKey, banCache, getBanLogs, logger }) =>
  async (userId) => {
    if (!userId) {
      throw new Error('SOCIAL_BAN_AUTHORITY_UNAVAILABLE');
    }

    if (!isEnabled(process.env.BAN_VIOLATIONS)) {
      return false;
    }

    const useRedis = isEnabled(process.env.USE_REDIS);
    const userKey = getBanCacheKey('user', userId, useRedis);
    const cachedUserBan = await banCache.get(userKey);
    if (cachedUserBan) {
      return true;
    }

    const banLogs = getBanLogs();
    const duration = banLogs.opts.ttl;
    if (duration <= 0) {
      return false;
    }

    const userBan = await banLogs.get(userId);
    if (!userBan) {
      return false;
    }

    const expiresAt = Number(userBan.expiresAt);
    if (!userBan.expiresAt || Number.isNaN(expiresAt)) {
      return true;
    }

    const timeLeft = expiresAt - Date.now();
    if (timeLeft <= 0) {
      await banLogs.delete(userId);
      return false;
    }

    await banCache.set(userKey, userBan, timeLeft).catch((error) =>
      logger.warn('[checkBan] Failed to write ban cache:', error),
    );
    return true;
  };

module.exports = createUserBanLookup;
