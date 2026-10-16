async function offboardCompanyWhatsAppLineUser(user, userId, env = process.env) {
  if (env.LEAF_WHATSAPP_COMPANY_LINES_ENABLED !== 'true') {
    return;
  }
  const persistedUserId = typeof user?._id === 'string' ? user._id : user?._id?.toString();
  const databaseUrl = env.LEAF_DATABASE_URL;
  if (
    typeof user?.tenantId !== 'string' ||
    user.tenantId.length === 0 ||
    user.tenantId.trim() !== user.tenantId ||
    typeof userId !== 'string' ||
    userId.length === 0 ||
    userId.trim() !== userId ||
    typeof persistedUserId !== 'string' ||
    persistedUserId.length === 0 ||
    persistedUserId !== userId
  ) {
    throw new Error('Company-line offboarding requires a matching persisted user and tenant');
  }

  if (
    typeof databaseUrl !== 'string' ||
    databaseUrl.length === 0 ||
    databaseUrl.trim() !== databaseUrl
  ) {
    throw new Error('Company-line offboarding requires a valid LEAF PostgreSQL URL');
  }

  let parsedDatabaseUrl;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('Company-line offboarding requires a valid LEAF PostgreSQL URL');
  }
  if (
    !['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol) ||
    parsedDatabaseUrl.pathname.length <= 1 ||
    (!parsedDatabaseUrl.hostname && !parsedDatabaseUrl.searchParams.get('host'))
  ) {
    throw new Error('Company-line offboarding requires a valid LEAF PostgreSQL URL');
  }

  const { Pool } = require('pg');
  const { WhatsAppCompanyLineStore } = require('@librechat/api');
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
  });
  let offboardFailed = false;
  let offboardError;
  try {
    const store = new WhatsAppCompanyLineStore(pool);
    await store.offboardPlatformUser({
      tenantId: user.tenantId,
      platformUserId: userId,
      changedByUserId: 'system:maintenance-cli',
      reason: 'Platform account deletion requested via maintenance CLI',
      occurredAt: new Date().toISOString(),
    });
  } catch (error) {
    offboardFailed = true;
    offboardError = error;
  }

  let poolCloseFailed = false;
  let poolCloseError;
  try {
    await pool.end();
  } catch (error) {
    poolCloseFailed = true;
    poolCloseError = error;
  }

  if (offboardFailed && poolCloseFailed) {
    throw new AggregateError(
      [offboardError, poolCloseError],
      'Company-line offboarding and database pool shutdown both failed',
    );
  }
  if (offboardFailed) throw offboardError;
  if (poolCloseFailed) throw poolCloseError;
}

module.exports = { offboardCompanyWhatsAppLineUser };
