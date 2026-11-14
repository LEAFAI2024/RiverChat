import type { SocialMethods } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';
import { createSocialSession, SocialSessionError } from './session';

const identity = {
  userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  openIMUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  state: 'provisioning' as const,
};

function createDependencies() {
  const db: Pick<
    SocialMethods,
    | 'getSocialIdentity'
    | 'reserveSocialIdentity'
    | 'activateSocialIdentity'
    | 'reserveSocialHubAddress'
    | 'getUniqueActiveSocialHubAddress'
  > = {
    getSocialIdentity: jest.fn().mockResolvedValue(null),
    reserveSocialIdentity: jest.fn().mockResolvedValue({ status: 'created', identity }),
    activateSocialIdentity: jest.fn().mockResolvedValue({
      status: 'updated',
      record: { ...identity, state: 'active' },
    }),
    reserveSocialHubAddress: jest.fn().mockImplementation(async (value) => ({
      status: 'created',
      record: { ...value, status: 'active' },
    })),
    getUniqueActiveSocialHubAddress: jest.fn().mockImplementation(async (value) => ({
      status: 'found',
      record: {
        tenantId: value.tenantId,
        hubAddress: `person:${identity.userId}`,
        openIMUserId: value.openIMUserId,
        status: 'active',
        createdBy: identity.userId,
      },
    })),
  };
  const openIM: OpenIMClient = {
    apiAddr: 'https://chat.test/api',
    wsAddr: 'wss://chat.test/msg_gateway',
    ensureUser: jest.fn().mockResolvedValue(undefined),
    issueUserToken: jest.fn().mockResolvedValue({ token: 'user-token', expireTimeSeconds: 600 }),
    requestForceLogout: jest.fn(),
    ensureGroup: jest.fn(),
    inviteGroupMembers: jest.fn().mockResolvedValue(undefined),
  };
  return { db, openIM };
}

describe('RiverChat Social session', () => {
  it('provisions and activates a mapped OpenIM identity without consulting NCP', async () => {
    const { db, openIM } = createDependencies();

    const result = await createSocialSession({
      userId: identity.userId,
      tenantId: 'tenant-a',
      nickname: 'River User',
      faceURL: '',
      db,
      openIM,
    });

    expect(result).toEqual({
      principalId: identity.userId,
      hubAddress: `person:${identity.userId}`,
      userID: identity.userId,
      token: 'user-token',
      expiresInSeconds: 600,
      apiAddr: 'https://chat.test/api',
      wsAddr: 'wss://chat.test/msg_gateway',
    });
    expect(db.reserveSocialIdentity).toHaveBeenCalledWith({
      userId: identity.userId,
      openIMUserId: identity.userId,
    });
    expect(openIM.ensureUser).toHaveBeenCalledWith({
      userID: identity.userId,
      nickname: 'River User',
      faceURL: '',
    });
    expect(db.activateSocialIdentity).toHaveBeenCalledWith({
      userId: identity.userId,
      openIMUserId: identity.userId,
      provisionedAt: expect.any(Date),
    });
  });

  it('fails closed when the authenticated profile has no display name', async () => {
    const { db, openIM } = createDependencies();

    await expect(
      createSocialSession({
        userId: identity.userId,
        tenantId: 'tenant-a',
        nickname: ' ',
        faceURL: '',
        db,
        openIM,
      }),
    ).rejects.toBeInstanceOf(SocialSessionError);
    expect(db.reserveSocialIdentity).not.toHaveBeenCalled();
    expect(openIM.issueUserToken).not.toHaveBeenCalled();
  });

  it('uses the existing stable identity when another request wins identity reservation', async () => {
    const { db, openIM } = createDependencies();
    const methods = db as jest.Mocked<typeof db>;
    methods.reserveSocialIdentity.mockResolvedValue({ status: 'conflict' });
    methods.getSocialIdentity
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...identity, state: 'active' });

    const result = await createSocialSession({
      tenantId: 'tenant-a',
      userId: identity.userId,
      nickname: 'River User',
      faceURL: '',
      db,
      openIM,
    });

    expect(result.userID).toBe(identity.userId);
    expect(db.activateSocialIdentity).not.toHaveBeenCalled();
  });

  it('does not issue an OpenIM token when identity activation fails', async () => {
    const { db, openIM } = createDependencies();
    (db.activateSocialIdentity as jest.Mock).mockResolvedValue({
      status: 'conflict',
    });

    await expect(
      createSocialSession({
        userId: identity.userId,
        tenantId: 'tenant-a',
        nickname: 'River User',
        faceURL: '',
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_IDENTITY_UNAVAILABLE' });
    expect(openIM.issueUserToken).not.toHaveBeenCalled();
  });
});
