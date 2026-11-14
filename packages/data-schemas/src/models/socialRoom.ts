import { Model } from 'mongoose';
import type { ISocialRoom } from '~/types/social';
import socialRoomSchema from '~/schema/socialRoom';

export function createSocialRoomModel(mongoose: typeof import('mongoose')): Model<ISocialRoom> {
  return mongoose.models.SocialRoom || mongoose.model<ISocialRoom>('SocialRoom', socialRoomSchema);
}
