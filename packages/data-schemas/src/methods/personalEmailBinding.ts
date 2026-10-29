import type { Model } from 'mongoose';
import type { PersonalEmailBinding } from '~/models/personalEmailBinding';

export type PersonalEmailBindingMethods = {
  assignPersonalEmailBinding: (binding: PersonalEmailBinding) => Promise<'created' | 'conflict'>;
  removePersonalEmailBinding: (tenantId: string, ownerId: string, nextcloudUserId: string) => Promise<boolean>;
  findPersonalEmailBinding: (
    tenantId: string,
    ownerId: string,
  ) => Promise<PersonalEmailBinding | null>;
};

export function createPersonalEmailBindingMethods(
  mongoose: typeof import('mongoose'),
): PersonalEmailBindingMethods {
  const model = (): Model<PersonalEmailBinding> => mongoose.models.PersonalEmailBinding;

  async function assignPersonalEmailBinding(
    binding: PersonalEmailBinding,
  ): Promise<'created' | 'conflict'> {
    if (Object.values(binding).some((value) => typeof value !== 'string' || !value.trim())) {
      throw new Error('PERSONAL_EMAIL_BINDING_INPUT_INVALID');
    }
    const Binding = model();
    await Binding.createIndexes();
    try {
      await Binding.findOneAndUpdate(
        {
          tenantId: binding.tenantId,
          ownerId: binding.ownerId,
          serverKey: binding.serverKey,
          nextcloudUserId: binding.nextcloudUserId,
        },
        { $set: { encryptedCredential: binding.encryptedCredential } },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
      );
      return 'created';
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        return 'conflict';
      }
      throw error;
    }
  }

  async function findPersonalEmailBinding(
    tenantId: string,
    ownerId: string,
  ): Promise<PersonalEmailBinding | null> {
    if (!tenantId.trim() || !ownerId.trim())
      throw new Error('PERSONAL_EMAIL_BINDING_CONTEXT_REQUIRED');
    return model()
      .findOne({ tenantId, ownerId })
      .select('+encryptedCredential')
      .lean<PersonalEmailBinding>();
  }

  async function removePersonalEmailBinding(tenantId: string, ownerId: string, nextcloudUserId: string): Promise<boolean> {
    if ([tenantId, ownerId, nextcloudUserId].some((value) => !value.trim() || value !== value.trim())) {
      throw new Error('PERSONAL_EMAIL_BINDING_INPUT_INVALID');
    }
    const result = await model().deleteOne({ tenantId, ownerId, nextcloudUserId });
    return result.deletedCount === 1;
  }

  return { assignPersonalEmailBinding, findPersonalEmailBinding, removePersonalEmailBinding };
}
