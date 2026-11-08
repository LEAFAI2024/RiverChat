import type { ManifestItem } from './draftFiles';
import { createDraftFileResolver, draftFilesMatchManifest } from './draftFiles';
import { createDraftStorageReader } from './draftStorage';

type Scope = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
};
type Ref = { fileId: string; version: string };
type StorageDeps = Parameters<typeof createDraftStorageReader>[0];

/** The host binds this to the authenticated request and supplies fresh private-context checks. */
export function createDraftAttachmentAccess(deps: {
  scope: Scope;
  lookup: StorageDeps['lookup'];
  runAsOwner: <T>(scope: Pick<Scope, 'tenantId' | 'userId'>, fn: () => Promise<T>) => Promise<T>;
  authorize: (scope: Scope, signal?: AbortSignal) => Promise<boolean>;
  openStorage: StorageDeps['openStorage'];
}) {
  const expected = { ...deps.scope };
  const match = (scope: Scope) =>
    scope.tenantId === expected.tenantId &&
    scope.userId === expected.userId &&
    scope.sessionId === expected.sessionId &&
    scope.projectId === expected.projectId &&
    scope.conversationId === expected.conversationId &&
    scope.mailboxId === expected.mailboxId &&
    scope.mailboxRevision === expected.mailboxRevision;
  const narrow = (scope: Scope) => ({
    tenantId: scope.tenantId,
    userId: scope.userId,
    projectId: scope.projectId,
    conversationId: scope.conversationId,
  });
  const scoped = narrow(expected);
  const check = (scope: typeof scoped, signal?: AbortSignal) =>
    scope.tenantId === scoped.tenantId &&
    scope.userId === scoped.userId &&
    scope.projectId === scoped.projectId &&
    scope.conversationId === scoped.conversationId
      ? deps.authorize({ ...expected }, signal)
      : Promise.resolve(false);
  const reader = createDraftStorageReader({
    lookup: (owner, ref) =>
      deps.runAsOwner({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        deps.lookup(owner, ref),
      ),
    authorizeProject: check,
    openStorage: deps.openStorage,
  });
  const resolver = createDraftFileResolver({
    readAuthorized: reader,
    isAuthorized: (scope, _manifest, signal) => check(scope, signal),
  });

  return {
    async resolveFiles(scope: Scope, refs: Ref[], signal?: AbortSignal) {
      if (!match(scope)) throw new Error('EMAIL_DRAFT_FILE_DENIED');
      return resolver(narrow(scope), refs, signal);
    },
    async verifyFiles(
      scope: Scope,
      manifest: ManifestItem[],
      signal?: AbortSignal,
    ): Promise<boolean> {
      if (!match(scope)) return false;
      const refs = manifest.map(({ fileId, version }) => ({ fileId, version }));
      try {
        const prepared = await resolver(narrow(scope), refs, signal);
        return draftFilesMatchManifest(refs, { files: prepared.files, manifest });
      } catch (error) {
        if (error instanceof Error && error.message === 'EMAIL_DRAFT_FILE_DENIED') return false;
        throw error;
      }
    },
  };
}
