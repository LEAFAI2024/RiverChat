import type { Model } from 'mongoose';
import type { IBrowserPasswordCredentialDocument } from '~/types/browserPasswordVault';
import browserPasswordCredentialSchema from '~/schema/browserPasswordVault';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

export function createBrowserPasswordCredentialModel(
  mongoose: typeof import('mongoose'),
): Model<IBrowserPasswordCredentialDocument> {
  applyTenantIsolation(browserPasswordCredentialSchema);
  return (
    mongoose.models.BrowserPasswordCredential ||
    mongoose.model<IBrowserPasswordCredentialDocument>(
      'BrowserPasswordCredential',
      browserPasswordCredentialSchema,
    )
  );
}
