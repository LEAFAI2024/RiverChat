export { LeafFoundation } from './foundation/service';
export { AccessRightClient } from './foundation/client';
export { FoundationError as LeafFoundationError } from './foundation/types';
export { createWorkHandoffAuthority } from './handoff/authority';
export { createCompanyEmailHandlers } from './company-email';
export { createPrivateEmailCredentialVault } from './email/credential';
export {
  createPrivateEmailCredentialVerifier,
  decodePrivateEmailCredentialKey,
} from './email/storageVerifier';
export { createPrivateEmailHostOptions, createPrivateEmailOwnerRunner } from './email/hostOptions';
export { createManualDraftAgentResolver } from './email/draftAgent';
export type { PrivateEmailHostDependencies, PrivateEmailHostOptions } from './email/hostOptions';
export { createRoundcubeCredentialVerifier } from './email/verifyCredentials';
export { createRoundcubePrivateReadProvider } from './email/roundcubeProvider';
export { createRoundcubeReadTransport } from './email/readTransport';
export * from './email/runtime';
export * from './login';
export { rejectUnsupportedLeafGeneration } from './login/guards';
export * from './whatsapp-company-lines';

export {
  createFilexHandlers,
  createFilexAccess,
  FilexAccessError,
  filexScopedPath,
  filexRelativePath,
  readFilexBytes,
} from './filex';
export type { FilexDependencies, FilexActorRequest, FilexSession } from './filex';
export {
  createFilexAssistantReader,
  createFilexAssistantTools,
  filexReadCapabilities,
} from './filex/tools';
export type {
  FilexReadPort,
  FilexReadInput,
  FilexReadOperation,
  FilexDocumentParser,
} from './filex/tools';
export { createFilexNativeHandlers } from './filex/native';
export { isFilexCapabilityToolName } from './filex/runtime';
export { createFilexUploadHandlers } from './filex/upload';
export { createFilexOperations } from './filex/operations';
export type {
  FilexOperationOutcome,
  FilexOperationKind,
  FilexOperations,
} from './filex/operations';
export { createFilexRealtimeHandlers, createFilexRealtimeAuthenticator } from './filex/realtime';
export { resolvePrivateEmailAdmissionContext } from './email/preflight';

export { bindPrivateEmailConversationPersistence } from './email/persistence';
