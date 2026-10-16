const mockPoolEnd = jest.fn();
const mockOffboardPlatformUser = jest.fn();
const mockPool = jest.fn(() => ({ end: mockPoolEnd }));
const mockStore = jest.fn(() => ({ offboardPlatformUser: mockOffboardPlatformUser }));

jest.mock('pg', () => ({ Pool: mockPool }));
jest.mock('@librechat/api', () => ({ WhatsAppCompanyLineStore: mockStore }));

const { offboardCompanyWhatsAppLineUser } = require('./company-line-user-offboarding');

describe('offboardCompanyWhatsAppLineUser', () => {
  const user = { _id: 'platform-user-1', tenantId: 'tenant-1' };
  const env = {
    LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
    LEAF_DATABASE_URL: 'postgres://leaf-postgres/leaf_test',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPoolEnd.mockResolvedValue(undefined);
    mockOffboardPlatformUser.mockResolvedValue(undefined);
  });

  it('does not connect to LEAF storage when the feature is disabled', async () => {
    await expect(
      offboardCompanyWhatsAppLineUser(user, 'platform-user-1', {
        ...env,
        LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'false',
      }),
    ).resolves.toBeUndefined();
    expect(mockPool).not.toHaveBeenCalled();
    expect(mockStore).not.toHaveBeenCalled();
  });

  it('fails closed when the requested platform user differs from the persisted user', async () => {
    await expect(offboardCompanyWhatsAppLineUser(user, 'different-user', env)).rejects.toThrow(
      'matching persisted user and tenant',
    );
    expect(mockPool).not.toHaveBeenCalled();
  });

  it.each([undefined, ' ', 'not-a-url', 'https://example.invalid/leaf', 'postgresql:///leaf_test'])(
    'fails closed before connecting when LEAF_DATABASE_URL is invalid: %s',
    async (databaseUrl) => {
      await expect(
        offboardCompanyWhatsAppLineUser(user, 'platform-user-1', {
          ...env,
          LEAF_DATABASE_URL: databaseUrl,
        }),
      ).rejects.toThrow('valid LEAF PostgreSQL URL');
      expect(mockPool).not.toHaveBeenCalled();
    },
  );

  it('offboards only the matching persisted tenant/user and closes the pool', async () => {
    await offboardCompanyWhatsAppLineUser(user, 'platform-user-1', env);

    expect(mockPool).toHaveBeenCalledWith({
      connectionString: env.LEAF_DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    });
    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(mockOffboardPlatformUser).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        platformUserId: 'platform-user-1',
        changedByUserId: 'system:maintenance-cli',
        reason: 'Platform account deletion requested via maintenance CLI',
      }),
    );
    expect(mockOffboardPlatformUser.mock.calls[0][0].occurredAt).toEqual(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    );
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('propagates a LEAF store failure and still closes the pool', async () => {
    mockOffboardPlatformUser.mockRejectedValue(new Error('offboarding failed'));

    await expect(offboardCompanyWhatsAppLineUser(user, 'platform-user-1', env)).rejects.toThrow(
      'offboarding failed',
    );
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('closes the pool when store construction fails', async () => {
    mockStore.mockImplementationOnce(() => {
      throw new Error('store construction failed');
    });

    await expect(offboardCompanyWhatsAppLineUser(user, 'platform-user-1', env)).rejects.toThrow(
      'store construction failed',
    );
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('preserves both the offboarding and pool-close failures', async () => {
    mockOffboardPlatformUser.mockRejectedValue(new Error('offboarding failed'));
    mockPoolEnd.mockRejectedValue(new Error('pool close failed'));

    const error = await offboardCompanyWhatsAppLineUser(user, 'platform-user-1', env).catch(
      (caught) => caught,
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors.map(({ message }) => message)).toEqual([
      'offboarding failed',
      'pool close failed',
    ]);
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('blocks completion when the offboarding succeeds but the pool cannot close', async () => {
    mockPoolEnd.mockRejectedValue(new Error('pool close failed'));

    await expect(offboardCompanyWhatsAppLineUser(user, 'platform-user-1', env)).rejects.toThrow(
      'pool close failed',
    );
    expect(mockOffboardPlatformUser).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });
});
