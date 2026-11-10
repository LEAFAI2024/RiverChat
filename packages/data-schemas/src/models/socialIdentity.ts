import { Model } from 'mongoose';
import type { ISocialIdentity } from '~/types';
import socialIdentitySchema from '~/schema/socialIdentity';

export function createSocialIdentityModel(
  mongoose: typeof import('mongoose'),
): Model<ISocialIdentity> {
  return (
    mongoose.models.SocialIdentity ||
    mongoose.model<ISocialIdentity>('SocialIdentity', socialIdentitySchema)
  );
}
