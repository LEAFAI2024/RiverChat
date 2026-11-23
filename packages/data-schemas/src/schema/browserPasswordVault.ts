import { Schema } from 'mongoose';
import type { IBrowserPasswordCredentialDocument } from '~/types/browserPasswordVault';

const browserPasswordCredentialSchema: Schema<IBrowserPasswordCredentialDocument> =
  new Schema<IBrowserPasswordCredentialDocument>(
    {
      credentialId: { type: String, required: true, unique: true, maxlength: 36 },
      tenantId: { type: String, required: true, index: true },
      userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      origin: { type: String, required: true, maxlength: 2048 },
      hostname: { type: String, required: true, maxlength: 255 },
      username: { type: String, required: true, trim: true, maxlength: 256 },
      encryptedPassword: { type: String, required: true, select: false, maxlength: 16384 },
    },
    { timestamps: true, minimize: false },
  );

browserPasswordCredentialSchema.index(
  { tenantId: 1, userId: 1, origin: 1 },
  { unique: true },
);

export default browserPasswordCredentialSchema;
