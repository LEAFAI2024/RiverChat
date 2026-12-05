import { logger } from '@librechat/data-schemas';
import type {
  AppConfig,
  PrivateEmailConversationCreateResult,
  PrivateMailboxIdentity,
} from '@librechat/data-schemas';
import type { PrivateEmailDraftPreview, PrivateEmailSentPreview } from 'librechat-data-provider';
import type { Request, RequestHandler, Router } from 'express';
import type {
  PrivateEmailDraftHost,
  PrivateEmailSendHost,
  PrivateEmailSendContext,
} from './hostTypes';
import type { createPrivateEmailReadOnlySession } from './readOnlySession';
import type { PrivateEmailFirstTurnAdmissionScope } from './admission';
import type { createManualDraftSendService } from './draftManualSend';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailDraftAssistantPort } from './draftMcp';
import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type { PrivateEmailInitialAssistant } from './initial';
import type { PrivateEmailHostOptions } from './hostOptions';
import type { LeafLoginBridge } from '../login/bridge';
import type { PrivateEmailActor } from './private';
import {
  createLeafPrivateEmailActorResolver,
  createLeafPrivateEmailContextResolver,
  createLeafPrivateEmailSessionCheck,
} from './leafActor';
import { createPrivateEmailSignInRedeemRouter, createPrivateEmailSignInRouter } from './signinHttp';
import { createPrivateEmailFirstTurnAdmission, privateEmailAdmissionId } from './admission';
import { awaitPrivateEmailConversationPersistence } from './persistence';
import { createPrivateEmailDraftPreviewRouter } from './draftPreview';
import { createPrivateEmailReviewModeRouter } from './reviewModeHttp';
import { createPrivateEmailMailboxesRouter } from './mailboxesHttp';
import { createPrivateEmailDraftRequestPort } from './draftRequest';
import { createPrivateEmailAttachmentService } from './attachment';
import { createPrivateDraftReadBridge } from './draftReadBridge';
import { createPrivateEmailConnectRouter } from './connectHttp';
import { createManualDraftRouter } from './draftManualHttp';
import { createPrivateEmailSendBridge } from './sendBridge';
import { isPrivateEmailInitialAssistant } from './initial';
import { LeafFeatureError } from '../features/permissions';
import { createPrivateMailboxConnector } from './connect';
import { createPrivateDraftBridge } from './draftBridge';
import { createPrivateEmailChatResolver } from './chat';
import { FoundationError } from '../foundation/types';
import { createPrivateEmailReadRouter } from './http';
import { createPrivateEmailService } from './service';

type ConnectDeps = Parameters<typeof createPrivateMailboxConnector>[0];
type ReadDeps = Parameters<typeof createPrivateEmailService>[0];

type Dependencies = Pick<
  ConnectDeps,
  | 'vault'
  | 'maxPasswordBytes'
  | 'canConnect'
  | 'verifyCredentials'
  | 'newMailboxId'
  | 'createMailbox'
> &
  Pick<
    ReadDeps,
    | 'findMailbox'
    | 'readCredential'
    | 'canReadEmail'
    | 'isProjectAllowed'
    | 'isPrivateContext'
    | 'readProvider'
  > & {
    listMailboxes: (owner: {
      tenantId: string;
      userId: string;
    }) => Promise<PrivateMailboxIdentity[]>;
    readReviewMode?: (
      owner: { tenantId: string; userId: string },
      mailboxId: string,
    ) => Promise<'risk_policy' | 'manual_review' | null>;
    writeReviewMode?: (
      owner: { tenantId: string; userId: string },
      mailboxId: string,
      mode: 'risk_policy' | 'manual_review',
    ) => Promise<boolean>;
    bridge: Pick<LeafLoginBridge, 'context'>;
    protectConversation?: NonNullable<PrivateEmailHostOptions['isOwnerPrivateConversation']>;
    requireAuth: RequestHandler;
    authorizeResponse: (request: Request) => Promise<void>;
    mailboxAddressForOwner?: ConnectDeps['mailboxAddressForOwner'];
    readOnlySession?: ReturnType<typeof createPrivateEmailReadOnlySession>;
    requireCsrf: RequestHandler;
    /** Host validates the selected mailbox; the service independently checks its owner. */
    selectMailbox: (request: Request, actor: PrivateEmailActor) => Promise<string>;
    maxBodyBytes: number;
    maxResponseBytes: number;
    /** Only configure with an atomic owner/Project authorization and single-use grant consumer. */
    draftBridge?: {
      bridgeKey: Buffer;
      consume: Parameters<typeof createPrivateDraftBridge>[0]['consume'];
    };
    /** Host must supply an atomic, live-authorized grant consumer. */
    draftReadBridge?: Parameters<typeof createPrivateDraftReadBridge>[0];
    draftSource?: Parameters<typeof createPrivateEmailDraftPreviewRouter>[0]['source'];
    draftRequest?: PrivateEmailDraftHost;
    manualDraftService?: ReturnType<typeof createManualDraftSendService>;
    manualDraftReceipts?: (
      scope: { tenantId: string; userId: string; sessionId: string },
      draft: PrivateEmailDraftPreview,
    ) => Promise<PrivateEmailSentPreview[]>;
    withReviewFence?: <T>(
      owner: { tenantId: string; userId: string },
      operation: () => Promise<T>,
    ) => Promise<T>;
    sendBridge?: Omit<Parameters<typeof createPrivateEmailSendBridge>[0], 'maxBodyBytes'>;
    sendRequest?: PrivateEmailSendHost;
    resolveAdmissionScope?: (
      request: Request,
      actor: PrivateEmailActor,
    ) => Promise<{ groupId: string; mailboxId: string } | null>;
    authorizeAdmission?: (
      request: Request,
      actor: PrivateEmailActor,
      groupId: string,
      conversationId: string,
    ) => Promise<boolean>;
  } & Pick<
    PrivateEmailHostOptions,
    | 'admissionKey'
    | 'createConversation'
    | 'isOwnerPrivateConversation'
    | 'isOwnerEmailConversation'
    | 'reportConnectFailure'
    | 'issueSignInTicket'
    | 'redeemSignInTicket'
    | 'signInBridgeKey'
    | 'sourceReferenceKey'
  >;

export type LeafPrivateEmailHostOptions = Omit<
  Dependencies,
  'bridge' | 'requireAuth' | 'mailboxAddressForOwner' | 'readOnlySession' | 'authorizeResponse'
>;

/** Server-side wiring only: the host must provide scoped repositories and trusted provider configuration. */
export function createLeafPrivateEmailRuntime(deps: Dependencies): {
  mailboxesRouter: Router;
  connectRouter: Router;
  readRouter: Router;
  signInRouter: Router;
  signInRedeemRouter: Router;
  draftRedeemRouter?: Router;
  draftReadRedeemRouter?: Router;
  draftPreviewRouter?: Router;
  manualDraftRouter?: Router;
  reviewModeRouter?: Router;
  createChatResolver: (
    port: PrivateEmailAssistantPort,
  ) => ReturnType<typeof createPrivateEmailChatResolver>;
  sendRedeemRouter?: Router;
  createDraftAssistantPort: (
    request: Request,
    readPort: PrivateEmailAssistantPort,
  ) => PrivateEmailDraftAssistantPort | undefined;
  createSendAssistantPort: (
    request: Request,
    readPort: PrivateEmailAssistantPort,
    context?: PrivateEmailSendContext,
  ) => PrivateEmailSendAssistantPort | undefined;
  createAssistantPort: (
    request: Request,
    checkProject?: (actor: PrivateEmailActor) => Promise<boolean>,
  ) => PrivateEmailAssistantPort | undefined;
  admitFirstTurn: (
    request: Request,
    input: PrivateEmailInitialAssistant & {
      projectId: string | null;
      conversationId: string;
      clientRequestId: string;
      claimToken: string;
      initialAgentId: string | null;
      endpoint: string;
      interfaceConfig: NonNullable<AppConfig['interfaceConfig']>;
      ownsClaim: (scope: PrivateEmailFirstTurnAdmissionScope) => Promise<boolean>;
    },
  ) => Promise<
    | { ok: true }
    | {
        ok: false;
        code:
          | 'EMAIL_ACCESS_DENIED'
          | 'EMAIL_PRIVATE_CONVERSATION_CONFLICT'
          | 'EMAIL_GENERATION_CLAIM_LOST'
          | 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN';
      }
    | { ok: false; code: 'EMAIL_PRIVATE_CONVERSATION_INCOMPLETE'; shellId: string }
  >;
} {
  const resolveActor = createLeafPrivateEmailActorResolver(deps.bridge);
  const resolveAuthContext = createLeafPrivateEmailContextResolver(deps.bridge);
  const isSessionValid = createLeafPrivateEmailSessionCheck(deps.bridge);
  const listMailboxes: Dependencies['listMailboxes'] = async (owner) => {
    const mailboxes = await deps.listMailboxes(owner);
    const emailAddress = deps.mailboxAddressForOwner?.(owner);
    if (!emailAddress) return mailboxes;
    return mailboxes.filter(
      (mailbox) =>
        mailbox.ownerUserId === owner.userId &&
        mailbox.tenantId === owner.tenantId &&
        mailbox.emailAddress === emailAddress,
    );
  };
  const selectAssistantMailbox = async (request: Request, actor: PrivateEmailActor) => {
    try {
      return await deps.selectMailbox(request, actor);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'EMAIL_MAILBOX_SELECTION_REQUIRED')
        throw error;
      const mailboxes = await listMailboxes({
        tenantId: actor.tenantId,
        userId: actor.userId,
      });
      const ownedActiveMailboxes = mailboxes.filter(
        (mailbox) =>
          mailbox.tenantId === actor.tenantId &&
          mailbox.ownerUserId === actor.userId &&
          mailbox.active === true,
      );
      if (ownedActiveMailboxes.length !== 1) throw error;
      return ownedActiveMailboxes[0].id;
    }
  };
  const authorizeSendDiscovery = async (request: Request) => {
    // Discovery runs before a first-turn conversation has been persisted. Check only
    // the authenticated Email entitlement and the owner's active mailbox here; the
    // request-bound sender still performs the full conversation and Project checks.
    await deps.authorizeResponse(request);
    const actor = await resolveActor(request);
    const mailboxId = await selectAssistantMailbox(request, actor);
    const mailbox = await readDependencies.findMailbox(actor, mailboxId);
    if (
      !mailbox ||
      mailbox.id !== mailboxId ||
      mailbox.active !== true ||
      mailbox.tenantId !== actor.tenantId ||
      mailbox.ownerUserId !== actor.userId ||
      !Number.isSafeInteger(mailbox.revision) ||
      mailbox.revision < 1
    )
      throw new FoundationError('EMAIL_ACCESS_DENIED');
  };
  const connect = createPrivateMailboxConnector({
    vault: deps.vault,
    maxPasswordBytes: deps.maxPasswordBytes,
    canConnect: deps.canConnect,
    mailboxAddressForOwner: deps.mailboxAddressForOwner,
    verifyCredentials: deps.verifyCredentials,
    newMailboxId: deps.newMailboxId,
    createMailbox: deps.createMailbox,
    isSessionValid,
  });
  const readDependencies: Parameters<typeof createPrivateEmailService>[0] = {
    vault: deps.vault,
    findMailbox: async (owner, mailboxId) => {
      const mailbox = await deps.findMailbox(owner, mailboxId);
      const emailAddress = deps.mailboxAddressForOwner?.(owner);
      return emailAddress && mailbox?.emailAddress !== emailAddress ? null : mailbox;
    },
    readCredential: async (owner, mailboxId, revision) => {
      const credential = await deps.readCredential(owner, mailboxId, revision);
      const emailAddress = deps.mailboxAddressForOwner?.(owner);
      return emailAddress && credential?.emailAddress !== emailAddress ? null : credential;
    },
    canReadEmail: deps.canReadEmail,
    isProjectAllowed: deps.isProjectAllowed,
    isPrivateContext: deps.isPrivateContext,
    readProvider: deps.readProvider,
    isSessionValid,
  };
  const read = createPrivateEmailService(readDependencies);
  const sourceReferences = createPrivateEmailAttachmentService({
    key: deps.sourceReferenceKey,
    read,
    diagnostic: (event) => logger.warn('[PrivateEmailShare] source verification failed', event),
  });
  const createAssistantPort = (
    request: Request,
    checkProject?: (actor: PrivateEmailActor) => Promise<boolean>,
  ): PrivateEmailAssistantPort | undefined => {
    const { protectConversation, isOwnerPrivateConversation } = deps;
    const isOwnerEmailConversation = deps.isOwnerEmailConversation ?? isOwnerPrivateConversation;
    if (
      !isOwnerPrivateConversation ||
      !isOwnerEmailConversation ||
      !protectConversation ||
      !checkProject
    )
      return undefined;
    const assistantRead = createPrivateEmailService({
      ...readDependencies,
      canReadEmail: async (actor) => {
        if (actor.surface !== 'ai') return false;
        await deps.authorizeResponse(request);
        return true;
      },
      isProjectAllowed: checkProject,
    });
    const captureRequest = request as Request & { privateEmailContentRead?: boolean };
    const resolveAiActor = async (projectId: string | null, conversationId: string) => {
      if (
        (projectId !== null &&
          (typeof projectId !== 'string' ||
            projectId.trim() !== projectId ||
            projectId.length === 0)) ||
        typeof conversationId !== 'string' ||
        conversationId.trim() !== conversationId ||
        conversationId.length === 0
      )
        throw new Error('EMAIL_ACCESS_DENIED');
      const human = await resolveActor(request);
      return { ...human, surface: 'ai' as const, projectId, conversationId };
    };
    const canUseOwnerConversation = async (projectId: string | null, conversationId: string) => {
      try {
        await awaitPrivateEmailConversationPersistence(request, conversationId);
        const actor = await resolveAiActor(projectId, conversationId);
        const privateConversation = await isOwnerEmailConversation({
          tenantId: actor.tenantId,
          userId: actor.userId,
          projectId,
          conversationId,
        });
        return privateConversation === true && (await checkProject(actor)) === true;
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') return false;
        throw error;
      }
    };
    const ensurePrivateConversation = async (projectId: string | null, conversationId: string) => {
      await awaitPrivateEmailConversationPersistence(request, conversationId);
      const actor = await resolveAiActor(projectId, conversationId);
      await deps.authorizeResponse(request);
      if ((await checkProject(actor)) !== true) return false;
      const protectedScope = await protectConversation({
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId,
        conversationId,
      });
      if (protectedScope !== true) return false;
      captureRequest.privateEmailContentRead = true;
      return true;
    };
    return {
      maxResponseBytes: deps.maxResponseBytes,
      authorizeRead: () => deps.authorizeResponse(request),
      resolveMailboxRevision: async (actor, mailboxId) => {
        const mailbox = await readDependencies.findMailbox(actor, mailboxId);
        return mailbox?.id === mailboxId &&
          mailbox.active === true &&
          mailbox.tenantId === actor.tenantId &&
          mailbox.ownerUserId === actor.userId
          ? mailbox.revision
          : null;
      },
      read: async (actor, mailboxId, input) => {
        const denied = { ok: false as const, error: { code: 'EMAIL_ACCESS_DENIED' as const } };
        if (
          actor.surface !== 'ai' ||
          (actor.projectId !== null &&
            (typeof actor.projectId !== 'string' ||
              !actor.projectId.trim() ||
              actor.projectId.trim() !== actor.projectId)) ||
          !actor.conversationId
        )
          return denied;
        const { projectId, conversationId } = actor;
        const matchesRequest = async () => {
          const current = await resolveAiActor(projectId, conversationId);
          return (
            current.userId === actor.userId &&
            current.tenantId === actor.tenantId &&
            current.sessionId === actor.sessionId
          );
        };
        if (!(await matchesRequest())) return denied;
        if (!(await ensurePrivateConversation(projectId, conversationId))) return denied;
        await deps.authorizeResponse(request);
        const result = await assistantRead(actor, mailboxId, input);
        await deps.authorizeResponse(request);
        if (!(await matchesRequest())) return denied;
        return result;
      },
      resolveAuthContext: () => resolveAuthContext(request),
      protectConversation: ensurePrivateConversation,
      canUseContext: canUseOwnerConversation,
      resolveContext: async (projectId, conversationId) => {
        const actor = await resolveAiActor(projectId, conversationId);
        if (
          !(await isOwnerEmailConversation({
            tenantId: actor.tenantId,
            userId: actor.userId,
            projectId,
            conversationId,
          }))
        )
          throw new Error('EMAIL_ACCESS_DENIED');
        return { actor, mailboxId: await selectAssistantMailbox(request, actor) };
      },
      read: async (actor, mailboxId, input) => {
        const denied = { ok: false as const, error: { code: 'EMAIL_ACCESS_DENIED' as const } };
        if (
          actor.surface !== 'ai' ||
          (actor.projectId !== null &&
            (typeof actor.projectId !== 'string' ||
              !actor.projectId.trim() ||
              actor.projectId.trim() !== actor.projectId)) ||
          !actor.conversationId
        )
          return denied;
        const { projectId, conversationId } = actor;
        const matchesRequest = async () => {
          const current = await resolveAiActor(projectId, conversationId);
          return (
            current.userId === actor.userId &&
            current.tenantId === actor.tenantId &&
            current.sessionId === actor.sessionId
          );
        };
        if (!(await matchesRequest())) return denied;
        if (!(await ensurePrivateConversation(projectId, conversationId))) return denied;
        await deps.authorizeResponse(request);
        const result = await assistantRead(actor, mailboxId, input);
        await deps.authorizeResponse(request);
        if (!(await matchesRequest())) return denied;
        return result;
      },
    };
  };
  const admitFirstTurn = async (
    request: Request,
    input: PrivateEmailInitialAssistant & {
      projectId: string | null;
      conversationId: string;
      clientRequestId: string;
      claimToken: string;
      initialAgentId: string | null;
      endpoint: string;
      interfaceConfig: NonNullable<AppConfig['interfaceConfig']>;
      ownsClaim: (scope: PrivateEmailFirstTurnAdmissionScope) => Promise<boolean>;
    },
  ) => {
    const { admissionKey, createConversation, resolveAdmissionScope, authorizeAdmission } = deps;
    const { isOwnerPrivateConversation } = deps;
    if (
      !admissionKey ||
      !createConversation ||
      !resolveAdmissionScope ||
      !authorizeAdmission ||
      !isOwnerPrivateConversation ||
      !isPrivateEmailInitialAssistant(input)
    )
      return { ok: false as const, code: 'EMAIL_ACCESS_DENIED' as const };
    let result;
    try {
      const actor = await resolveActor(request);
      if (actor.surface !== 'human')
        return { ok: false as const, code: 'EMAIL_ACCESS_DENIED' as const };
      const selected = await resolveAdmissionScope(request, actor);
      if (!selected) return { ok: false as const, code: 'EMAIL_ACCESS_DENIED' as const };
      const scope: PrivateEmailFirstTurnAdmissionScope = {
        ...actor,
        surface: 'ai',
        projectId: input.projectId,
        conversationId: input.conversationId,
        mailboxId: selected.mailboxId,
        groupId: selected.groupId,
        initialAgentId: input.initialAgentId,
        clientRequestId: input.clientRequestId,
        claimToken: input.claimToken,
      };
      const admission = createPrivateEmailFirstTurnAdmission({
        ownsClaim: input.ownsClaim,
        authorize: async (candidate) => {
          const current = await resolveActor(request);
          if (
            current.userId !== candidate.userId ||
            current.tenantId !== candidate.tenantId ||
            current.sessionId !== candidate.sessionId
          )
            return false;
          await deps.authorizeResponse(request);
          const currentSelection = await resolveAdmissionScope(request, current);
          return (
            currentSelection?.groupId === candidate.groupId &&
            currentSelection.mailboxId === candidate.mailboxId &&
            (await authorizeAdmission(
              request,
              { ...current, surface: 'ai' },
              candidate.groupId,
              candidate.conversationId,
            )) === true
          );
        },
        createShell: async (candidate): Promise<PrivateEmailConversationCreateResult> =>
          createConversation({
            tenantId: candidate.tenantId,
            userId: candidate.userId,
            projectId: candidate.projectId,
            conversationId: candidate.conversationId,
            endpoint: input.endpoint,
            interfaceConfig: input.interfaceConfig,
            initialAgentId: candidate.initialAgentId,
            admissionId: privateEmailAdmissionId(admissionKey, candidate),
          }),
        isPrivate: async (candidate) =>
          (await isOwnerPrivateConversation({
            tenantId: candidate.tenantId,
            userId: candidate.userId,
            projectId: candidate.projectId,
            conversationId: candidate.conversationId,
          })) === true,
      });
      result = await admission(scope);
    } catch {
      // Identity, authorization, and persistence failures can have an unknown
      // outcome. Callers must retry the same idempotent admission and must not
      // start a shared-context turn.
      return { ok: false as const, code: 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN' as const };
    }
    if (result.ok) {
      (request as Request & { privateEmailContentRead?: boolean }).privateEmailContentRead = true;
    }
    return result;
  };
  return {
    createAssistantPort,
    createChatResolver: (port) =>
      createPrivateEmailChatResolver({
        key: deps.sourceReferenceKey,
        port,
        diagnostic: (event) => logger.warn('[PrivateEmailShare] chat resolution failed', event),
      }),
    ...(deps.readReviewMode &&
      deps.writeReviewMode && {
        reviewModeRouter: createPrivateEmailReviewModeRouter({
          requireAuth: deps.requireAuth,
          requireCsrf: deps.requireCsrf,
          authorize: deps.authorizeResponse,
          resolveActor,
          read: deps.readReviewMode,
          write: deps.writeReviewMode,
        }),
      }),
    admitFirstTurn,
    ...(deps.draftReadBridge && {
      draftReadRedeemRouter: createPrivateDraftReadBridge(deps.draftReadBridge),
    }),
    ...(deps.draftSource && {
      draftPreviewRouter: createPrivateEmailDraftPreviewRouter({
        requireAuth: deps.requireAuth,
        requireCsrf: deps.requireCsrf,
        resolveActor,
        authorize: deps.authorizeResponse,
        source: deps.draftSource,
      }),
    }),
    ...(deps.manualDraftService && {
      manualDraftRouter: createManualDraftRouter({
        requireAuth: deps.requireAuth,
        requireCsrf: deps.requireCsrf,
        resolveScope: async (request) => {
          await deps.authorizeResponse(request);
          const actor = await resolveActor(request);
          if (actor.surface !== 'human') throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
          return { tenantId: actor.tenantId, userId: actor.userId, sessionId: actor.sessionId };
        },
        service: deps.manualDraftService,
        listReceipts: deps.manualDraftReceipts,
      }),
    }),
    createSendAssistantPort: (request, readPort, context) => {
      if (!context) return undefined;
      const sendPort = deps.sendRequest?.(request, readPort, context);
      if (!sendPort) return undefined;
      return {
        ...sendPort,
        authorizeDiscovery: () => authorizeSendDiscovery(request),
      };
    },
    createDraftAssistantPort: (request, readPort) => {
      const draft = deps.draftRequest;
      if (!draft || !deps.draftBridge) return undefined;
      const { authorizeCreate, authorizeUpdate, resolveScope, ...draftService } = draft;
      return createPrivateEmailDraftRequestPort({
        ...draftService,
        readPort,
        authorizeCreate: () => authorizeCreate(request),
        ...(authorizeUpdate && { authorizeUpdate: () => authorizeUpdate(request) }),
        resolveScope: (...args) => resolveScope(request, ...args),
      });
    },
    ...(deps.draftBridge && {
      draftRedeemRouter: createPrivateDraftBridge({
        ...deps.draftBridge,
        maxBodyBytes: deps.maxBodyBytes,
      }),
    }),
    ...(deps.sendBridge && {
      sendRedeemRouter: createPrivateEmailSendBridge({
        ...deps.sendBridge,
        maxBodyBytes: deps.maxBodyBytes,
      }),
    }),
    mailboxesRouter: createPrivateEmailMailboxesRouter({
      requireAuth: deps.requireAuth,
      resolveActor,
      listMailboxes,
    }),
    connectRouter: createPrivateEmailConnectRouter({
      requireAuth: deps.requireAuth,
      requireCsrf: deps.requireCsrf,
      reportFailure: deps.reportConnectFailure,
      maxBodyBytes: deps.maxBodyBytes,
      resolveActor,
      connect,
    }),
    readRouter: createPrivateEmailReadRouter({
      requireAuth: deps.requireAuth,
      authorizeResponse: deps.authorizeResponse,
      requireCsrf: deps.requireCsrf,
      issueSourceReference: sourceReferences.issue,
      readSourceDetail: sourceReferences.detail,
      readSourceAttachment: sourceReferences.downloadAttachment,
      maxBodyBytes: deps.maxBodyBytes,
      maxResponseBytes: deps.maxResponseBytes,
      resolveContext: async (request) => {
        const actor = await resolveActor(request);
        return { actor, mailboxId: await deps.selectMailbox(request, actor) };
      },
      read,
    }),
    signInRouter: createPrivateEmailSignInRouter({
      requireAuth: deps.requireAuth,
      requireCsrf: deps.requireCsrf,
      resolveActor,
      isSessionValid,
      canReadEmail: deps.canReadEmail,
      issueTicket: async (actor, mailboxId) => {
        const scope = await deps.readOnlySession?.issue(actor, mailboxId);
        return deps.issueSignInTicket(actor, mailboxId, scope);
      },
      redeemTicket: deps.redeemSignInTicket,
      maxBodyBytes: deps.maxBodyBytes,
    }),
    signInRedeemRouter: createPrivateEmailSignInRedeemRouter({
      redeemTicket: deps.redeemSignInTicket,
      maxBodyBytes: deps.maxBodyBytes,
      bridgeKey: deps.signInBridgeKey,
      checkReadOnlyScope: deps.readOnlySession?.check,
    }),
  };
}
