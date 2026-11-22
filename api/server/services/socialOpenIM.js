function getOpenIMConfig(env = process.env) {
  const {
    OPENIM_API_URL: apiUrl,
    OPENIM_PUBLIC_API_URL: apiAddr,
    OPENIM_PUBLIC_WS_URL: wsAddr,
    OPENIM_ADMIN_USER_ID: adminUserId,
    OPENIM_SECRET: secret,
  } = env;
  const timeoutMs = Number(env.OPENIM_REQUEST_TIMEOUT_MS ?? '10000');
  if (
    !apiUrl ||
    !apiAddr ||
    !wsAddr ||
    !adminUserId ||
    !secret ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0
  )
    return undefined;
  return { apiUrl, apiAddr, wsAddr, adminUserId, secret, timeoutMs };
}

module.exports = { getOpenIMConfig };
