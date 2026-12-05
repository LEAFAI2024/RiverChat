const { resolveEmailSendPilotConfig } = require('./emailSendPilotConfig');

describe('Email send pilot settings', () => {
  it('uses the configured tenant and allows explicit disable', () => {
    const env = {
      CAPABILITY_HUB_EMAIL_SEND_ENABLED: 'true',
      CAPABILITY_HUB_EMAIL_SEND_PILOT_TENANT_ID: 'old-tenant',
    };
    expect(
      resolveEmailSendPilotConfig({ emailSendEnabled: true, emailSendPilotTenantId: 'pilot' }, env),
    ).toEqual({ sendEnabled: true, sendPilotTenantId: 'pilot' });
    expect(resolveEmailSendPilotConfig({ emailSendEnabled: false }, env).sendEnabled).toBe(false);
  });

  it('keeps the existing environment configuration and defaults to disabled', () => {
    expect(resolveEmailSendPilotConfig(undefined, {})).toEqual({
      sendEnabled: false,
      sendPilotTenantId: undefined,
    });
    expect(
      resolveEmailSendPilotConfig(undefined, {
        CAPABILITY_HUB_EMAIL_SEND_ENABLED: 'true',
        CAPABILITY_HUB_EMAIL_SEND_PILOT_TENANT_ID: 'pilot',
      }),
    ).toEqual({ sendEnabled: true, sendPilotTenantId: 'pilot' });
  });
});
