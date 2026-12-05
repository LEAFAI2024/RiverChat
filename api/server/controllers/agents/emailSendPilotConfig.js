/** Resolve the server-owned pilot settings shared by new and resumed runs. */
function resolveEmailSendPilotConfig(execution, env) {
  return {
    sendEnabled: execution?.emailSendEnabled ?? env.CAPABILITY_HUB_EMAIL_SEND_ENABLED === 'true',
    sendPilotTenantId:
      execution?.emailSendPilotTenantId ?? env.CAPABILITY_HUB_EMAIL_SEND_PILOT_TENANT_ID,
  };
}

module.exports = { resolveEmailSendPilotConfig };
