import type { Model } from 'mongoose';
import type { ISocialIdentity } from '~/types/social';

/** Detects reserved or active human identities before assigning an OpenIM ID to an Agent. */
export function createSocialHumanIdentityLookup(identityModel: () => Model<ISocialIdentity>) {
  return async (openIMUserId: string): Promise<boolean> => {
    if (typeof openIMUserId !== 'string' || !openIMUserId || openIMUserId.trim() !== openIMUserId) {
      throw new Error('INVALID_SOCIAL_IDENTITY_LOOKUP');
    }
    return (await identityModel().exists({ openIMUserId })) !== null;
  };
}
