import { z } from 'zod';
import { hkdfSync } from 'node:crypto';
import type {
  AppConfig,
  PrivateEmailSendReceipt,
  PrivateEmailSendReservation,
} from '@librechat/data-schemas';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type { createPrivateEmailApprovalStore } from '@librechat/data-schemas';
import type { createActionGovernanceMethods } from '@librechat/data-schemas';
import type { createPrivateEmailSendJournal } from '@librechat/data-schemas';
import type { createPrivateDraftJournal } from '@librechat/data-schemas';
import type { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import type { PrivateEmailDraftHost, PrivateEmailSendHost } from './hostTypes';
import type { PrivateEmailApprovalExpectation } from './sendApprovalHost';
import type { createDraftStorageReader } from './draftStorage';
import type { PrivateEmailSendContent } from './sendApproval';
import type { LeafPrivateEmailHostOptions } from './runtime';
import type { PrivateEmailActor } from './private';
import {
  createPrivateDraftGenerationVerifier,
  createPrivateDraftContextOperationResolver,
} from './draftInvocation';
import {
  resolveActionApprovalGeneration,
  digestActionApprovalArguments,
} from '../../actionGovernance/approval';
import {
  createPrivateEmailSendIntentVault,
  createPrivateEmailSendIntentRevalidator,
} from './sendIntent';
import {
  createPrivateEmailWriteAccess,
  createPrivateEmailSendWriteAuthorization,
} from './writeAccess';
import { createPrivateEmailCrsAssessor, matchesPrivateEmailCrsPolicy } from './sendCrs';
import { createPrivateEmailSendInstructionResolver } from './sendInstruction';
import { createPrivateEmailApprovalHost } from './sendApprovalHost';
import { createPrivateEmailSendRequestPort } from './sendRequest';
import { createPrivateEmailSendAuthority } from './sendAuthority';
import { createPrivateEmailSendGrantService } from './sendGrant';
import { createDraftAttachmentAccess } from './draftAttachments';
import { createPrivateEmailSendService } from './sendService';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createRoundcubeDeadlineFetch } from './hostOptions';
import { createPrivateEmailSendProvider } from './sendHost';
import { openPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailDraftHost } from './draftHost';
import { buildPrivateEmailSendMime } from './sendMime';
import { createDraftLocalOpener } from './draftLocal';
import { privateEmailSourceResponse } from './input';

type Storage = Parameters<typeof createDraftStorageReader>[0];
type Owner = { tenantId: string; userId: string };
type Scope = Pick<
  PrivateEmailSendReservation,
  | 'tenantId'
  | 'userId'
  | 'sessionId'
  | 'projectId'
  | 'conversationId'
  | 'mailboxId'
  | 'mailboxRevision'
>;

export type PrivateEmailSenderDependencies = {
  baseUrl: string;
  fetch: Parameters<typeof createRoundcubeDeadlineFetch>[0];
  journal: ReturnType<typeof createPrivateEmailSendJournal>;
  drafts: ReturnType<typeof createPrivateDraftJournal>;
  approvals: ReturnType<typeof createPrivateEmailApprovalStore>;
  generation: Pick<GenerationJobManagerClass, 'getJob'>;
  sources: OwnedNativeUserInstructionReader;
  runAsOwner: <T>(owner: Owner, operation: () => Promise<T>) => Promise<T>;
  policies: Pick<ReturnType<typeof createActionGovernanceMethods>, 'getActionPoliciesForScopes'>;
  fileLookup: Storage['lookup'];
  /** Optional trusted storage adapter; otherwise use the configured Linux local storage. */
  openStorage?: Storage['openStorage'];
  loadConfig: () => Promise<AppConfig>;
};

/** Assemble the actual request sender and the durable redemption side from the same stores. */
export function createPrivateEmailSender(
  deps: PrivateEmailSenderDependencies & {
    host: LeafPrivateEmailHostOptions;
    /** Revalidates session, selected PMS Group, membership and durable private conversation. */
    resolveGroup: (scope: Scope) => Promise<string | null>;
  },
): {
  draftRequest: PrivateEmailDraftHost;
  draftBridge: {
    bridgeKey: Buffer;
    consume: ReturnType<typeof createPrivateEmailDraftHost>['draftGrant']['consumeHashes'];
  };
  sendRequest: PrivateEmailSendHost;
  sendBridge: {
    bridgeKey: Buffer;
    consume: ReturnType<typeof createPrivateEmailSendGrantService>['consumeHashes'];
  };
} {
  const key = Buffer.from(
    hkdfSync('sha256', deps.host.sourceReferenceKey, '', 'leaf-email-send-runtime-v1', 32),
  );
  const intentVault = createPrivateEmailSendIntentVault(key);
  const readPolicies = (tenantId: string, groupId: string) =>
    deps.policies.getActionPoliciesForScopes({
      tenantId,
      scopes: [{ scopeType: 'project', scopeId: groupId }],
    });
  const verifyGeneration = createPrivateDraftGenerationVerifier(deps.generation);
  const asActor = (scope: Scope): PrivateEmailActor => ({ ...scope, surface: 'ai' });
  const ownerScope = async (scope: Scope) => {
    if (!(await deps.resolveGroup(scope))) return false;
    const mailbox = await deps.host.findMailbox(scope, scope.mailboxId);
    return (
      mailbox?.active === true &&
      mailbox.id === scope.mailboxId &&
      mailbox.tenantId === scope.tenantId &&
      mailbox.ownerUserId === scope.userId &&
      mailbox.revision === scope.mailboxRevision
    );
  };
  const filesFor = async (
    scope: Scope,
    refs: { fileId: string; version: string }[],
    signal?: AbortSignal,
  ) => {
    if (refs.length === 0) {
      if (!(await ownerScope(scope))) throw new Error('EMAIL_SEND_ACCESS_DENIED');
      return { files: [], manifest: [] };
    }
    const openStorage =
      deps.openStorage ??
      (await (async () => {
        const config = await deps.loadConfig();
        if (!config.paths) throw new Error('EMAIL_SEND_STORAGE_UNAVAILABLE');
        return createDraftLocalOpener({
          uploads: config.paths.uploads,
          images: config.paths.imageOutput,
        });
      })());
    const access = createDraftAttachmentAccess({
      scope,
      lookup: deps.fileLookup,
      runAsOwner: deps.runAsOwner,
      authorize: ownerScope,
      openStorage,
    });
    return access.resolveFiles(
      scope,
      refs.map(({ fileId, version }) => ({ fileId, version })),
      signal,
    );
  };
  const scopeFor = (content: PrivateEmailSendContent, sessionId: string): Scope => ({
    tenantId: content.tenantId,
    userId: content.userId,
    sessionId,
    projectId: content.projectId,
    conversationId: content.conversationId,
    mailboxId: content.mailboxId,
    mailboxRevision: content.mailboxRevision,
  });
  const authorizeDetached = async (content: PrivateEmailSendContent, sessionId: string) => {
    const scope = scopeFor(content, sessionId);
    if (!(await ownerScope(scope))) return false;
    const mailbox = await deps.host.findMailbox(scope, scope.mailboxId);
    if (mailbox?.emailAddress !== content.from || content.envelopeFrom !== content.from)
      return false;
    const current = await filesFor(scope, content.attachments);
    return (
      digestActionApprovalArguments(current.manifest) ===
      digestActionApprovalArguments(content.attachments)
    );
  };
  const grant = createPrivateEmailSendGrantService({
    key,
    lifetimeMs: 30_000,
    arm: deps.journal.armGrant,
    consume: deps.journal.consumeGrant,
    runAsOwner: deps.runAsOwner,
    authorizeCurrent: (reservation) =>
      deps.runAsOwner(reservation, () =>
        createPrivateEmailSendIntentRevalidator({
          vault: intentVault,
          readIntent: deps.journal.readIntent,
          authorizeWrite: authorizeDetached,
          resolveProjectGroup: (content) =>
            deps.resolveGroup(scopeFor(content, reservation.sessionId)),
          readPolicies,
        })(reservation),
      ),
  });
  const provider = createPrivateEmailSendProvider({
    baseUrl: deps.baseUrl,
    fetch: createRoundcubeDeadlineFetch(deps.fetch, 20_000),
    maxBodyBytes: deps.host.maxResponseBytes,
    maxCookieHeaderBytes: 16 * 1024,
    maxIdentityAttempts: 3,
    grant,
  });
  const draftKey = Buffer.from(
    hkdfSync('sha256', deps.host.sourceReferenceKey, '', 'leaf-email-draft-runtime-v1', 32),
  );
  const authorizeDraft = async (scope: Scope) =>
    (await ownerScope(scope)) && (await deps.host.isOwnerPrivateConversation?.(scope)) === true;
  const draftFilesMatch = async (
    scope: Scope,
    manifest: Awaited<ReturnType<typeof filesFor>>['manifest'],
    signal?: AbortSignal,
  ) => {
    const current = await filesFor(scope, manifest, signal);
    return (
      digestActionApprovalArguments(current.manifest) === digestActionApprovalArguments(manifest)
    );
  };
  const draftHost = createPrivateEmailDraftHost({
    grant: {
      key: draftKey,
      lifetimeMs: 30_000,
      runAsOwner: deps.runAsOwner,
      arm: (reservation, proof) =>
        deps.runAsOwner(reservation, () => deps.drafts.armDispatch(reservation, proof)),
      readFileBindings: deps.drafts.readPendingFileBindings,
      authorizeAndConsume: async (reservation, proof, files) => {
        if (!(await authorizeDraft(reservation))) return false;
        const current = await filesFor(reservation, files);
        const bindings = current.manifest.map(({ fileId, version, sha256, size }) => ({
          fileId,
          version,
          sha256,
          size,
        }));
        if (digestActionApprovalArguments(bindings) !== digestActionApprovalArguments(files))
          return false;
        if (!(await authorizeDraft(reservation))) return false;
        return deps.drafts.consumeDispatch(reservation, proof, files);
      },
    },
    roundcube: {
      baseUrl: deps.baseUrl,
      fetch: createRoundcubeDeadlineFetch(deps.fetch, 20_000),
      maxBodyBytes: deps.host.maxResponseBytes,
      maxCookieHeaderBytes: 16 * 1024,
      maxIdentityAttempts: 3,
    },
  });
  const authorizeDraftRequest = async (request: Parameters<PrivateEmailSendHost>[0]) => {
    const parsed = z
      .object({ user: z.object({ id: z.string().min(1), tenantId: z.string().min(1) }) })
      .safeParse(request);
    if (!parsed.success) throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
  };
  const draftRequest: PrivateEmailDraftHost = {
    operationKey: draftKey,
    verifyGeneration,
    authorizeCreate: authorizeDraftRequest,
    authorizeUpdate: authorizeDraftRequest,
    resolveScope: async (request, { actor, mailboxId }) => {
      const parsed = z
        .object({ user: z.object({ id: z.string(), tenantId: z.string() }) })
        .safeParse(request);
      if (
        !parsed.success ||
        actor.surface !== 'ai' ||
        parsed.data.user.id !== actor.userId ||
        parsed.data.user.tenantId !== actor.tenantId ||
        (actor.projectId !== null &&
          (typeof actor.projectId !== 'string' ||
            !actor.projectId.trim() ||
            actor.projectId.trim() !== actor.projectId)) ||
        !actor.conversationId
      )
        return null;
      const mailbox = await deps.host.findMailbox(actor, mailboxId);
      if (!mailbox) return null;
      const scope: Scope = {
        ...actor,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
        mailboxId,
        mailboxRevision: mailbox.revision,
      };
      return (await authorizeDraft(scope)) ? scope : null;
    },
    service: {
      journal: {
        reserve: (reservation, files) =>
          deps.runAsOwner(reservation, () => deps.drafts.reserve(reservation, files)),
        complete: (reservation, receipt) =>
          deps.runAsOwner(reservation, () => deps.drafts.complete(reservation, receipt)),
        releaseBeforeDispatch: (reservation) =>
          deps.runAsOwner(reservation, () => deps.drafts.releaseBeforeDispatch(reservation)),
      },
      vault: deps.host.vault,
      findMailbox: deps.host.findMailbox,
      readCredential: deps.host.readCredential,
      resolveFiles: filesFor,
      verifyFiles: draftFilesMatch,
      saveProvider: draftHost.saveProvider,
    },
  };
  const connectionFor = async (content: PrivateEmailSendContent) => {
    const credential = await deps.host.readCredential(
      content,
      content.mailboxId,
      content.mailboxRevision,
    );
    if (
      !credential ||
      credential.revision !== content.mailboxRevision ||
      credential.authMode !== 'password' ||
      credential.emailAddress !== content.from
    )
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const bundle = openPrivateEmailBundle(
      deps.host.vault,
      {
        tenantId: content.tenantId,
        userId: content.userId,
        mailboxId: content.mailboxId,
      },
      credential.sealedCredential,
    );
    if (bundle.emailAddress !== credential.emailAddress)
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    return {
      emailAddress: credential.emailAddress,
      authMode: credential.authMode,
      secret: bundle.password,
      identity: bundle.identity,
    };
  };
  const sendRequest: PrivateEmailSendHost = (request, readPort, context) => {
    const native = z
      .object({
        user: z.object({
          id: z.string().min(1),
          tenantId: z.string().min(1).nullable().optional(),
        }),
      })
      .safeParse(request);
    if (!native.success) throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const nativeUserId = native.data.user.id;
    const nativeTenantId = native.data.user.tenantId ?? undefined;
    const requestPolicies: typeof readPolicies = (tenantId, groupId) =>
      deps.runAsOwner({ tenantId, userId: nativeUserId }, () => readPolicies(tenantId, groupId));
    const writeAccess = createPrivateEmailWriteAccess({
      readPort,
      findMailbox: deps.host.findMailbox,
    });
    const authorizeWrite = createPrivateEmailSendWriteAuthorization({
      readPort,
      findMailbox: deps.host.findMailbox,
    });
    const currentScope = async (content: PrivateEmailSendContent) => {
      const current = await readPort.resolveContext(context.projectId, context.conversationId);
      if (current.actor.userId !== nativeUserId) throw new Error('EMAIL_SEND_ACCESS_DENIED');
      const scope = await writeAccess(current.actor, current.mailboxId);
      if (
        !scope ||
        scope.projectId !== content.projectId ||
        scope.conversationId !== content.conversationId ||
        scope.mailboxId !== content.mailboxId ||
        scope.userId !== content.userId ||
        scope.tenantId !== content.tenantId ||
        scope.mailboxRevision !== content.mailboxRevision
      )
        throw new Error('EMAIL_SEND_ACCESS_DENIED');
      return scope;
    };
    const resolveGroup = async (content: PrivateEmailSendContent) =>
      deps.resolveGroup(await currentScope(content));
    const readPolicy = async (content: PrivateEmailSendContent) => {
      const group = await resolveGroup(content);
      if (!group) throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
      const policies = await requestPolicies(content.tenantId, group);
      if (policies.length !== 1) throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
      return {
        policyVersion: policies[0].version,
        policyGroupId: group,
        policyDigest: digestActionApprovalArguments(policies[0]),
      };
    };
    const approvalScope = (expected: PrivateEmailApprovalExpectation) => {
      return {
        tenantId: expected.tenantId,
        userId: expected.userId,
        projectId: expected.projectId,
        conversationId: expected.conversationId,
        mailboxId: expected.mailboxId,
        approvalDigest: expected.approvalDigest,
        responseMessageId: expected.generation.responseMessageId,
        generationCreatedAt: expected.generation.generationCreatedAt,
        policyVersion: expected.policyVersion,
        policyGroupId: expected.policyGroupId,
        policyDigest: expected.policyDigest,
      };
    };
    const approval = createPrivateEmailApprovalHost({
      resolveCurrentGeneration: async (content) => {
        const generation = resolveActionApprovalGeneration(context.response, content.userId);
        return {
          responseMessageId: generation.assistantMessageId,
          generationCreatedAt: generation.runEpoch,
        };
      },
      readReceipt: (expected) =>
        deps.runAsOwner(expected, () => deps.approvals.read(approvalScope(expected))),
      consumeReceipt: (receiptId, expected) =>
        deps.runAsOwner(expected, () => deps.approvals.consume(receiptId, approvalScope(expected))),
      isPolicyCurrent: async (content, expected) =>
        matchesPrivateEmailCrsPolicy(
          expected,
          await resolveGroup(content),
          await requestPolicies(content.tenantId, expected.policyGroupId),
        ),
    });
    const resolveContent: Parameters<
      typeof createPrivateEmailSendRequestPort
    >[0]['resolveContent'] = async (input, actor, mailboxId) => {
      if (actor.userId !== nativeUserId) throw new Error('EMAIL_SEND_ACCESS_DENIED');
      // The current source API cannot return the original MIME/attachment bytes.
      // Reject forwarding rather than sending only the model's text as a forward.
      if (input.action === 'forward') throw new Error('EMAIL_SEND_FORWARD_UNAVAILABLE');
      const scope = await writeAccess(actor, mailboxId);
      if (!scope?.mailboxAddress) throw new Error('EMAIL_SEND_ACCESS_DENIED');
      const files = await filesFor(scope, input.attachments);
      return parsePrivateEmailSendContent({
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: context.projectId,
        conversationId: context.conversationId,
        mailboxId,
        mailboxRevision: scope.mailboxRevision,
        from: scope.mailboxAddress,
        envelopeFrom: scope.mailboxAddress,
        envelopeRecipients: [...input.to, ...input.cc, ...input.bcc],
        ...input,
        attachments: files.manifest,
      });
    };
    const scopedJournal = {
      lookup: (r: PrivateEmailSendReservation) => deps.runAsOwner(r, () => deps.journal.lookup(r)),
      reserve: (r: PrivateEmailSendReservation) =>
        deps.runAsOwner(r, () => deps.journal.reserve(r)),
      complete: (r: PrivateEmailSendReservation, receipt: PrivateEmailSendReceipt) =>
        deps.runAsOwner(r, () => deps.journal.complete(r, receipt)),
      releaseBeforeDispatch: (r: PrivateEmailSendReservation) =>
        deps.runAsOwner(r, () => deps.journal.releaseBeforeDispatch(r)),
      cancelBeforeProviderCall: (r: PrivateEmailSendReservation) =>
        deps.runAsOwner(r, () => deps.journal.cancelBeforeProviderCall(r)),
    };
    return createPrivateEmailSendRequestPort({
      request,
      readPort,
      context,
      resolveContent,
      authorizeSend: async () => {
        const current = await readPort.resolveContext(context.projectId, context.conversationId);
        if (current.actor.userId !== nativeUserId) throw new Error('EMAIL_SEND_ACCESS_DENIED');
        if (!(await writeAccess(current.actor, current.mailboxId)))
          throw new Error('EMAIL_SEND_ACCESS_DENIED');
      },
      store: {
        recordReview: (review) =>
          deps.runAsOwner(review, () => deps.approvals.recordReview(review)),
        readReview: (identity) =>
          deps.runAsOwner(identity, () => deps.approvals.readReview(identity)),
        finalizeReview: (identity, receipt) =>
          deps.runAsOwner(identity, () => deps.approvals.finalizeReview(identity, receipt)),
      },
      createSend: (assessContent) =>
        createPrivateEmailSendService({
          operationKey: key,
          journal: scopedJournal,
          verifyGeneration,
          resolveUserInstruction: createPrivateEmailSendInstructionResolver({
            response: context.response,
            userId: nativeUserId,
            nativeTenantId,
            sources: deps.sources,
          }),
          authorize: authorizeWrite,
          assess: createPrivateEmailCrsAssessor({
            resolveProjectGroup: resolveGroup,
            readPolicies: requestPolicies,
            assessContent,
          }),
          hasApproval: async (content, digest) =>
            approval.hasApproval(content, digest, await readPolicy(content)),
          prepareMime: async (content, operationId) => {
            const scope = await currentScope(content);
            const prepared = await filesFor(scope, content.attachments);
            if (
              digestActionApprovalArguments(prepared.manifest) !==
              digestActionApprovalArguments(content.attachments)
            )
              throw new Error('EMAIL_SEND_ACCESS_DENIED');
            let sourceMessageId: string | undefined;
            if (content.sourceMessage) {
              const source = privateEmailSourceResponse.parse(
                await deps.host.readProvider(await connectionFor(content), {
                  operation: 'source',
                  folder: content.sourceMessage.folder,
                  uid: String(content.sourceMessage.uid),
                  uidValidity: String(content.sourceMessage.uidValidity),
                }),
              );
              sourceMessageId = source.messageId;
            }
            return buildPrivateEmailSendMime(content, {
              operationId,
              sourceMessageId,
              maxBytes: 120_000,
              files: prepared.files.map((file) => ({ ...file, bytes: file.content })),
            });
          },
          authorizeAndBegin: createPrivateEmailSendAuthority({
            authorizeWrite,
            resolveProjectGroup: resolveGroup,
            readPolicies: requestPolicies,
            consumeApproval: approval.consumeApproval,
            intentVault,
            verifyInvocation: async (reservation, invocation) => {
              await createPrivateDraftContextOperationResolver(key, verifyGeneration)(invocation, {
                actor: asActor(reservation),
                mailboxId: reservation.mailboxId,
              });
              return true;
            },
            markDispatch: (reservation, sealed) =>
              deps.runAsOwner(reservation, () => deps.journal.markDispatch(reservation, sealed)),
          }),
          send: async (envelope, mime, dispatch, signal) =>
            provider(await connectionFor(dispatch.content), envelope, mime, dispatch, signal),
        }),
    });
  };
  return {
    draftRequest,
    draftBridge: {
      bridgeKey: deps.host.signInBridgeKey,
      consume: draftHost.draftGrant.consumeHashes,
    },
    sendRequest,
    sendBridge: { bridgeKey: deps.host.signInBridgeKey, consume: grant.consumeHashes },
  };
}
