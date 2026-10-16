const mockPoolEnd = jest.fn();
const mockOffboardPlatformUser = jest.fn();
const mockPool = { end: mockPoolEnd };

jest.mock('pg', () => ({
  Pool: jest.fn(() => mockPool),
}));
jest.mock('@librechat/api', () => ({
  WhatsAppCompanyLineStore: jest.fn(() => ({
    offboardPlatformUser: (...args) => mockOffboardPlatformUser(...args),
  })),
}));

const { Pool } = require('pg');
const { WhatsAppCompanyLineStore } = require('@librechat/api');
const { offboardCompanyWhatsAppLineUser } = require('../company-line-user-offboarding');

const user = { _id: 'platform-user-1', tenantId: 'tenant-1' };
const userId = 'platform-user-1';

describe('company WhatsApp line user offboarding for maintenance deletion', () => {
  beforeEach(() => {
    Pool.mockClear();
    WhatsAppCompanyLineStore.mockClear();
    mockPoolEnd.mockReset().mockResolvedValue(undefined);
    mockOffboardPlatformUser.mockReset().mockResolvedValue(undefined);
  });

  it('does not connect when company-line ownership is disabled', async () => {
    await expect(
      offboardCompanyWhatsAppLineUser(user, userId, {
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'false',
      }),
    ).resolves.toBeUndefined();

    expect(Pool).not.toHaveBeenCalled();
    expect(WhatsAppCompanyLineStore).not.toHaveBeenCalled();
  });

  it('fails closed before connecting when persisted tenant or database configuration is missing', async () => {
    await expect(
      offboardCompanyWhatsAppLineUser({}, userId, {
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
        LEAF_DATABASE_URL: 'postgres://local.invalid/database',
      }),
    ).rejects.toThrow('Company-line offboarding requires a matching persisted user and tenant');

    expect(Pool).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    ' ',
    'not-a-url',
    'https://example.invalid/database',
    'postgresql:///database',
  ])('rejects an invalid PostgreSQL URL before connecting: %s', async (databaseUrl) => {
    await expect(
      offboardCompanyWhatsAppLineUser(user, userId, {
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
        LEAF_DATABASE_URL: databaseUrl,
      }),
    ).rejects.toThrow('valid LEAF PostgreSQL URL');

    expect(Pool).not.toHaveBeenCalled();
  });

  it('revokes the tenant user assignment and always closes the database pool', async () => {
    await expect(
      offboardCompanyWhatsAppLineUser(user, userId, {
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
        LEAF_DATABASE_URL: 'postgres://local.invalid/database',
      }),
    ).resolves.toBeUndefined();

    expect(Pool).toHaveBeenCalledWith({
      connectionString: 'postgres://local.invalid/database',
      max: 1,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    });
    expect(WhatsAppCompanyLineStore).toHaveBeenCalledWith(mockPool);
    expect(mockOffboardPlatformUser).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      platformUserId: userId,
      changedByUserId: 'system:maintenance-cli',
      reason: 'Platform account deletion requested via maintenance CLI',
      occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    });
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('propagates revocation failure and closes the pool before deletion can proceed', async () => {
    mockOffboardPlatformUser.mockRejectedValueOnce(new Error('assignment revocation failed'));

    await expect(
      offboardCompanyWhatsAppLineUser(user, userId, {
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
        LEAF_DATABASE_URL: 'postgres://local.invalid/database',
      }),
    ).rejects.toThrow('assignment revocation failed');

    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });
});
