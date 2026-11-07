import type { PrivateMailboxIdentity } from '@librechat/data-schemas';
import type { Request, RequestHandler, Router } from 'express';
import type { createPrivateEmailReadOnlySession } from './readOnlySession';
import type { PrivateEmailHostOptions } from './hostOptions';
import type { LeafLoginBridge } from '../login/bridge';
import type { PrivateEmailActor } from './private';
import {
  createLeafPrivateEmailActorResolver,
  createLeafPrivateEmailSessionCheck,
} from './leafActor';
import { createPrivateEmailSignInRedeemRouter, createPrivateEmailSignInRouter } from './signinHttp';
import { createPrivateEmailMailboxesRouter } from './mailboxesHttp';
import { createPrivateEmailConnectRouter } from './connectHttp';
import { createPrivateMailboxConnector } from './connect';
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
    bridge: Pick<LeafLoginBridge, 'context'>;
    requireAuth: RequestHandler;
    authorizeResponse: (request: Request) => Promise<void>;
    mailboxAddressForOwner?: ConnectDeps['mailboxAddressForOwner'];
    readOnlySession?: ReturnType<typeof createPrivateEmailReadOnlySession>;
    requireCsrf: RequestHandler;
    /** Host validates the selected mailbox; the service independently checks its owner. */
    selectMailbox: (request: Request, actor: PrivateEmailActor) => Promise<string>;
    maxBodyBytes: number;
    maxResponseBytes: number;
  } & Pick<
    PrivateEmailHostOptions,
    | 'reportConnectFailure'
    | 'issueSignInTicket'
    | 'redeemSignInTicket'
    | 'signInBridgeKey'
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
} {
  const resolveActor = createLeafPrivateEmailActorResolver(deps.bridge);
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
  const read = createPrivateEmailService({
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
  });
  return {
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
