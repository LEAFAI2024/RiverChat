import type { PrivateEmailActor } from './private';
import { createPrivateDraftReadScopedGrantService } from './draftReadScopedGrant';
import { createPrivateDraftReadBridge } from './draftReadBridge';

type Identity = {
  mailboxId: string;
  mailboxRevision: number;
  folder: string;
  uid: number;
  uidValidity: number;
};
type Scope = Identity & {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
};
type Proof = { ticketHash: string; sessionHash: string };
type Store = {
  arm: (scope: Scope, proof: Proof, expiresAt: Date) => Promise<void>;
  consume: (scope: Scope, proof: Proof) => Promise<boolean>;
  revoke: (scope: Scope, proof: Proof) => Promise<boolean>;
};
type Dependencies = {
  grantKey: Buffer;
  bridgeKey: Buffer;
  lifetimeMs: number;
  store: Store;
  runAsOwner: <T>(owner: { tenantId: string; userId: string }, fn: () => Promise<T>) => Promise<T>;
  /** Must recheck the current session, selected Project and owner mailbox revision. */
  authorizeCurrent: (actor: PrivateEmailActor, identity: Identity) => Promise<boolean>;
};

/** Connect only to a trusted request-bound issuer; the returned bridge is HMAC-protected. */
export function createPrivateDraftReadAuthority(deps: Dependencies): {
  issue: (
    actor: PrivateEmailActor,
    input: { cookie: string; identity: Identity },
  ) => Promise<string>;
  bridgeOptions: Parameters<typeof createPrivateDraftReadBridge>[0];
  bridge: ReturnType<typeof createPrivateDraftReadBridge>;
} {
  const scopeFor = (actor: PrivateEmailActor, identity: Identity): Scope => ({
    tenantId: actor.tenantId,
    userId: actor.userId,
    sessionId: actor.sessionId,
    projectId: actor.projectId,
    ...identity,
  });
  const grant = createPrivateDraftReadScopedGrantService({
    key: deps.grantKey,
    lifetimeMs: deps.lifetimeMs,
    authorizeAndArm: async (actor, proof) => {
      const principal = Object.freeze({ ...actor });
      const identity = Object.freeze({ ...proof.identity });
      const scope = Object.freeze(scopeFor(principal, identity));
      const tokenProof = Object.freeze({
        ticketHash: proof.ticketHash,
        sessionHash: proof.sessionHash,
      });
      return deps.runAsOwner(principal, async () => {
        if ((await deps.authorizeCurrent(principal, identity)) !== true) return false;
        await deps.store.arm(scope, tokenProof, proof.expiresAt);
        try {
          if ((await deps.authorizeCurrent(principal, identity)) === true) return true;
        } catch (error) {
          await deps.store.revoke(scope, tokenProof);
          throw error;
        }
        await deps.store.revoke(scope, tokenProof);
        return false;
      });
    },
    authorizeAndConsume: async (actor, proof) => {
      const principal = Object.freeze({ ...actor });
      const identity = Object.freeze({ ...proof.identity });
      const scope = Object.freeze(scopeFor(principal, identity));
      const tokenProof = Object.freeze({
        ticketHash: proof.ticketHash,
        sessionHash: proof.sessionHash,
      });
      return deps.runAsOwner(principal, async () => {
        if ((await deps.authorizeCurrent(principal, identity)) !== true) return false;
        if ((await deps.store.consume(scope, tokenProof)) !== true) return false;
        return (await deps.authorizeCurrent(principal, identity)) === true;
      });
    },
  });
  const bridgeOptions: Parameters<typeof createPrivateDraftReadBridge>[0] = {
    bridgeKey: deps.bridgeKey,
    maxBodyBytes: 16384,
    consume: ({ grant: token, sessionHash, identity }) =>
      grant.consumeHashes(token, { sessionHash, identity }),
  };
  return {
    issue: grant.issue,
    bridgeOptions,
    get bridge() {
      return createPrivateDraftReadBridge(bridgeOptions);
    },
  };
}
