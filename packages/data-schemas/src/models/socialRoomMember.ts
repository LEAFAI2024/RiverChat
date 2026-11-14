import { Model } from 'mongoose';
import type { ISocialRoomMember } from '~/types/social';
import socialRoomMemberSchema from '~/schema/socialRoomMember';

export function createSocialRoomMemberModel(
  mongoose: typeof import('mongoose'),
): Model<ISocialRoomMember> {
  return (
    mongoose.models.SocialRoomMember ||
    mongoose.model<ISocialRoomMember>('SocialRoomMember', socialRoomMemberSchema)
  );
}
