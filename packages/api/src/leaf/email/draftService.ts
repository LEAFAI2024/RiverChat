import type { PrivateDraftJournal, PrivateDraftReservation } from '@librechat/data-schemas';
import type { FileSnapshot, ManifestItem } from './draftFiles';
import type { RoundcubeIdentity } from './identity';
import type { PrivateMailbox } from './private';
import { createPrivateEmailCredentialVault } from './credential';
import { openPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailDraftWriter } from './draft';
import { draftFilesMatchManifest } from './draftFiles';

type Scope = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
};

type Draft = {
  operation: 'create' | 'update';
  operationId: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  previous?: { uid: number; uidValidity: number };
  attachments?: { fileId: string; version: string }[];
};

type Dependencies = {
  journal: PrivateDraftJournal;
  resolveFiles?: (
    scope: Scope,
    refs: NonNullable<Draft['attachments']>,
    signal?: AbortSignal,
  ) => Promise<{ files: FileSnapshot[]; manifest: ManifestItem[] }>;
  verifyFiles?: (scope: Scope, manifest: ManifestItem[], signal?: AbortSignal) => Promise<boolean>;
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  authorize: (operation: Draft['operation']) => Promise<Scope | null>;
  findMailbox: (
    owner: { tenantId: string; userId: string },
    id: string,
  ) => Promise<PrivateMailbox | null>;
  readCredential: (
    owner: { tenantId: string; userId: string },
    id: string,
    revision: number,
  ) => Promise<{
    emailAddress: string;
    authMode: 'password' | 'oauth2';
    sealedCredential: string;
    revision: number;
  } | null>;
  saveProvider: (
    connection: {
      emailAddress: string;
      authMode: 'password';
      secret: string;
      identity: RoundcubeIdentity;
    },
    draft: Omit<Draft, 'attachments'> & { attachments?: FileSnapshot[] },
    beforeDispatch: () => Promise<void>,
    reservation: PrivateDraftReservation,
    signal?: AbortSignal,
  ) => Promise<unknown>;
};

/** Binds the writer to owner-scoped credentials and fresh authorization at dispatch. */
export function createPrivateEmailDraftService(
  deps: Dependencies,
): ReturnType<typeof createPrivateEmailDraftWriter> {
  return createPrivateEmailDraftWriter({
    ...deps.journal,
    authorize: deps.authorize,
    resolveFiles: deps.resolveFiles,
    save: async (scope, input, markDispatched, reservation, signal, preparedFiles) => {
      if (
        preparedFiles &&
        (!deps.verifyFiles ||
          !input.attachments ||
          !draftFilesMatchManifest(input.attachments, preparedFiles))
      )
        throw new Error('EMAIL_ACCESS_DENIED');
      const owner = { tenantId: scope.tenantId, userId: scope.userId };
      const mailbox = await deps.findMailbox(owner, scope.mailboxId);
      if (
        !mailbox?.active ||
        mailbox.id !== scope.mailboxId ||
        mailbox.tenantId !== owner.tenantId ||
        mailbox.ownerUserId !== owner.userId ||
        mailbox.revision !== scope.mailboxRevision
      ) {
        throw new Error('EMAIL_ACCESS_DENIED');
      }
      const credential = await deps.readCredential(owner, mailbox.id, mailbox.revision);
      if (
        !credential ||
        credential.revision !== mailbox.revision ||
        credential.authMode !== 'password' ||
        credential.emailAddress !== mailbox.emailAddress
      ) {
        throw new Error('EMAIL_CREDENTIAL_UNAVAILABLE');
      }
      const bundle = openPrivateEmailBundle(
        deps.vault,
        { ...owner, mailboxId: mailbox.id },
        credential.sealedCredential,
      );
      if (bundle.emailAddress !== credential.emailAddress)
        throw new Error('EMAIL_CREDENTIAL_BINDING_INVALID');
      const outboundFiles = preparedFiles?.files.map((file) => ({
        ...file,
        content: Buffer.from(file.content),
      }));
      return deps.saveProvider(
        {
          emailAddress: credential.emailAddress,
          authMode: 'password',
          secret: bundle.password,
          identity: bundle.identity,
        },
        { ...input, attachments: outboundFiles },
        async () => {
          const current = await deps.authorize(input.operation);
          const currentMailbox = await deps.findMailbox(owner, scope.mailboxId);
          if (
            (preparedFiles &&
              (!input.attachments ||
                !draftFilesMatchManifest(input.attachments, preparedFiles) ||
                !(await deps.verifyFiles?.(
                  scope,
                  preparedFiles.manifest.map((entry) => ({ ...entry })),
                  signal,
                )))) ||
            !current ||
            current.tenantId !== scope.tenantId ||
            current.userId !== scope.userId ||
            current.sessionId !== scope.sessionId ||
            current.projectId !== scope.projectId ||
            current.conversationId !== scope.conversationId ||
            current.mailboxId !== scope.mailboxId ||
            current.mailboxRevision !== scope.mailboxRevision ||
            !currentMailbox?.active ||
            currentMailbox.id !== scope.mailboxId ||
            currentMailbox.tenantId !== scope.tenantId ||
            currentMailbox.ownerUserId !== scope.userId ||
            currentMailbox.revision !== scope.mailboxRevision
          ) {
            throw new Error('EMAIL_ACCESS_DENIED');
          }
          if (
            preparedFiles &&
            (!input.attachments ||
              !outboundFiles ||
              !draftFilesMatchManifest(input.attachments, preparedFiles) ||
              !draftFilesMatchManifest(input.attachments, {
                files: outboundFiles,
                manifest: preparedFiles.manifest,
              }))
          ) {
            throw new Error('EMAIL_ACCESS_DENIED');
          }
          markDispatched();
        },
        reservation,
        signal,
      );
    },
  });
}
