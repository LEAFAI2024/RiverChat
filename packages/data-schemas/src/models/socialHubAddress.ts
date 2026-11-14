import { Model } from 'mongoose';
import type { ISocialHubAddress } from '~/types/social';
import socialHubAddressSchema from '~/schema/socialHubAddress';

export function createSocialHubAddressModel(
  mongoose: typeof import('mongoose'),
): Model<ISocialHubAddress> {
  return (
    mongoose.models.SocialHubAddress ||
    mongoose.model<ISocialHubAddress>('SocialHubAddress', socialHubAddressSchema)
  );
}
