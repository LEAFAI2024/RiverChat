import type { SocialIdentityRecord, SocialMethods } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';

export class SocialSessionError extends Error {
  constructor(
    readonly code:
      | 'SOCIAL_IDENTITY_CONFLICT'
      | 'SOCIAL_PROFILE_INCOMPLETE'
      | 'SOCIAL_IDENTITY_UNAVAILABLE'
      | 'SOCIAL_HUB_ADDRESS_UNAVAILABLE'
      | 'SOCIAL_SESSION_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'SocialSessionError';
  }
}

export type SocialSession = {
  principalId: string;
  hubAddress: string;
  userID: string;
  token: string;
  expiresInSeconds: number;
  apiAddr: string;
  wsAddr: string;
};

export async function ensureSocialIdentity(input: {
  userId: string;
  nickname: string;
  faceURL: string;
  db: Pick<SocialMethods, 'getSocialIdentity' | 'reserveSocialIdentity' | 'activateSocialIdentity'>;
  openIM: OpenIMClient;
}): Promise<SocialIdentityRecord> {
  const { userId, nickname, faceURL, db, openIM } = input;
  if (!userId.trim() || !nickname.trim()) {
    throw new SocialSessionError('SOCIAL_PROFILE_INCOMPLETE');
  }

  let identity = await db.getSocialIdentity(userId);
  if (!identity) {
    const reservation = await db.reserveSocialIdentity({
      userId,
      openIMUserId: userId,
    });
    if (reservation.status === 'conflict') {
      identity = await db.getSocialIdentity(userId);
      if (!identity || identity.state === 'disabled') {
        throw new SocialSessionError('SOCIAL_IDENTITY_CONFLICT');
      }
    } else {
      identity = reservation.identity;
    }
  }
  if (!identity || identity.state === 'disabled') {
    throw new SocialSessionError('SOCIAL_IDENTITY_UNAVAILABLE');
  }

  await openIM.ensureUser({ userID: identity.openIMUserId, nickname, faceURL });
  if (identity.state === 'provisioning') {
    const activation = await db.activateSocialIdentity({
      userId,
      openIMUserId: identity.openIMUserId,
      provisionedAt: new Date(),
    });
    if (activation.status !== 'updated' && activation.status !== 'already_applied') {
      throw new SocialSessionError('SOCIAL_IDENTITY_UNAVAILABLE');
    }
    identity = activation.record;
  }
  return identity;
}

export async function createSocialSession(input: {
  tenantId: string;
  userId: string;
  nickname: string;
  faceURL: string;
  db: Pick<
    SocialMethods,
    | 'getSocialIdentity'
    | 'reserveSocialIdentity'
    | 'activateSocialIdentity'
    | 'reserveSocialHubAddress'
    | 'getUniqueActiveSocialHubAddress'
  >;
  openIM: OpenIMClient;
}): Promise<SocialSession> {
  const { openIM } = input;
  if (
    !/^[a-f\d]{24}$/i.test(input.userId) ||
    !input.tenantId ||
    input.tenantId.trim() !== input.tenantId
  ) {
    throw new SocialSessionError('SOCIAL_PROFILE_INCOMPLETE');
  }
  const identity = await ensureSocialIdentity(input);
  const hubAddress = `person:${input.userId}`;
  const reservation = await input.db.reserveSocialHubAddress({
    tenantId: input.tenantId,
    hubAddress,
    openIMUserId: identity.openIMUserId,
    createdBy: input.userId,
  });
  if (
    reservation.status === 'conflict' ||
    reservation.record.status !== 'active' ||
    reservation.record.openIMUserId !== identity.openIMUserId
  ) {
    throw new SocialSessionError('SOCIAL_HUB_ADDRESS_UNAVAILABLE');
  }
  const reverse = await input.db.getUniqueActiveSocialHubAddress({
    tenantId: input.tenantId,
    openIMUserId: identity.openIMUserId,
  });
  if (reverse.status !== 'found' || reverse.record.hubAddress !== hubAddress) {
    throw new SocialSessionError('SOCIAL_HUB_ADDRESS_UNAVAILABLE');
  }
  const issued = await openIM.issueUserToken(identity.openIMUserId);
  return {
    principalId: input.userId,
    hubAddress,
    userID: identity.openIMUserId,
    token: issued.token,
    expiresInSeconds: issued.expireTimeSeconds,
    apiAddr: openIM.apiAddr,
    wsAddr: openIM.wsAddr,
  };
}
