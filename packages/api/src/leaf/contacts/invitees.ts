import { Router } from 'express';
import type { TenantLeafDirectoryAccount, TenantLeafDirectoryPage } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { ProjectIdentityCandidate, ProjectIdentityPage } from '../foundation/service';
import type { NativeLeafUser } from '../login/provision';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

const PROJECT_INVITEE_PAGE_SIZE = 20;
const ID = /^[a-f\d]{24}$/i;
const GROUP = /^[1-9]\d*$/;

export interface ProjectInvitee {
  userId: string;
  displayName: string;
  email?: string;
}

export interface ProjectInviteePage {
  groupId: string;
  items: ProjectInvitee[];
  coverage: 'complete' | 'partial';
  hasMore: boolean;
  nextCursor: string | null;
}

interface ProjectInviteeCandidate {
  riverUserId: string;
  leafUserId: string;
  identity?: ProjectIdentityCandidate;
  account?: TenantLeafDirectoryAccount;
  ambiguousSource: boolean;
}

interface Cursor {
  version: 1;
  tenantId: string;
  groupId: string;
  actorRiverUserId: string;
  search: string;
  includeSelf: boolean;
  afterRiverUserId: string;
}

export interface ProjectInviteeHttpOptions {
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  authorizeActor: (owner: AuthContext, groupId: string) => Promise<void>;
  listIdentities: (
    tenantId: string,
    afterRiverUserId: string | null,
    limit: number,
    search: string,
  ) => Promise<ProjectIdentityPage>;
  listAccounts: (
    tenantId: string,
    afterRiverUserId: string | null,
    limit: number,
    search: string,
  ) => Promise<TenantLeafDirectoryPage>;
  findNativeUser: (
    riverUserId: string,
    identity: { tenantId: string; leafUserId: string },
  ) => Promise<NativeLeafUser | null>;
  verifyCandidateAccess: (input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    groupId: string;
    requireIdentity: boolean;
  }) => Promise<boolean>;
  reportFailure: (code: string) => void;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function parseCursor(
  value: string | undefined,
  owner: AuthContext,
  groupId: string,
  search: string,
  includeSelf: boolean,
): string | null {
  if (value === undefined) return null;
  if (value.length > 512) throw new FoundationError('CONTACTS_CURSOR_INVALID');
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      !decoded ||
      typeof decoded !== 'object' ||
      Array.isArray(decoded) ||
      !('version' in decoded) ||
      decoded.version !== 1 ||
      !('tenantId' in decoded) ||
      decoded.tenantId !== owner.tenantId ||
      !('groupId' in decoded) ||
      decoded.groupId !== groupId ||
      !('actorRiverUserId' in decoded) ||
      decoded.actorRiverUserId !== owner.riverUserId ||
      !('search' in decoded) ||
      decoded.search !== search ||
      !('includeSelf' in decoded) ||
      decoded.includeSelf !== includeSelf ||
      !('afterRiverUserId' in decoded) ||
      typeof decoded.afterRiverUserId !== 'string' ||
      !ID.test(decoded.afterRiverUserId)
    ) {
      throw new FoundationError('CONTACTS_CURSOR_INVALID');
    }
    return decoded.afterRiverUserId.toLowerCase();
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('CONTACTS_CURSOR_INVALID');
  }
}

function sameSession(left: AuthContext, right: AuthContext): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.riverUserId === right.riverUserId &&
    left.leafUserId === right.leafUserId &&
    left.sessionId === right.sessionId
  );
}

function mergeCandidates(
  identityPage: ProjectIdentityPage,
  accountPage: TenantLeafDirectoryPage,
): ProjectInviteeCandidate[] {
  const candidates = new Map<string, ProjectInviteeCandidate>();
  for (const identity of identityPage.items) {
    if (!ID.test(identity.riverUserId)) throw new FoundationError('CONTACTS_IDENTITY_INVALID');
    candidates.set(identity.riverUserId.toLowerCase(), {
      riverUserId: identity.riverUserId.toLowerCase(),
      leafUserId: identity.leafUserId,
      identity,
      ambiguousSource: identity.ambiguousSource,
    });
  }
  for (const account of accountPage.items) {
    if (!ID.test(account.riverUserId) || !account.tenantId || !account.leafUserId.trim()) {
      throw new FoundationError('CONTACTS_IDENTITY_INVALID');
    }
    const key = account.riverUserId.toLowerCase();
    const existing = candidates.get(key);
    if (existing) {
      existing.account = account;
      if (existing.leafUserId !== account.leafUserId) existing.ambiguousSource = true;
      existing.ambiguousSource ||= account.ambiguousSource;
    } else {
      candidates.set(key, {
        riverUserId: key,
        leafUserId: account.leafUserId,
        account,
        ambiguousSource: account.ambiguousSource,
      });
    }
  }
  return [...candidates.values()].sort((left, right) => {
    if (left.riverUserId < right.riverUserId) return -1;
    if (left.riverUserId > right.riverUserId) return 1;
    return 0;
  });
}

function matchesSearch(displayName: string, email: string | undefined, search: string): boolean {
  const query = search.trim().toLowerCase();
  return (
    query.length === 0 ||
    displayName.toLowerCase().includes(query) ||
    (email !== undefined && email.toLowerCase().includes(query))
  );
}

function isCurrentNativeIdentity(
  user: NativeLeafUser | null,
  candidate: ProjectInviteeCandidate,
  tenantId: string,
): user is NativeLeafUser {
  if (
    !user ||
    user._id?.toString().toLowerCase() !== candidate.riverUserId ||
    user.provider !== 'leaf' ||
    user.idOnTheSource !== candidate.leafUserId
  ) {
    return false;
  }
  if (typeof user.tenantId === 'string' && user.tenantId.length > 0)
    return user.tenantId === tenantId;
  return candidate.identity !== undefined;
}

async function mapBounded<T, R>(
  values: readonly T[],
  concurrency: number,
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const result: R[] = [];
  for (let start = 0; start < values.length; start += concurrency) {
    const outcomes = await Promise.allSettled(
      values.slice(start, start + concurrency).map((value) => map(value)),
    );
    const failed = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    result.push(
      ...outcomes.map((outcome) => {
        if (outcome.status !== 'fulfilled') throw new FoundationError('CONTACTS_DIRECTORY_FAILED');
        return outcome.value;
      }),
    );
  }
  return result;
}

function failureStatus(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (
    [
      'GROUP_NOT_AUTHORIZED',
      'PERMISSION_DENIED',
      'ACCESS_DENIED',
      'ACCESS_NO_GROUP_ACCESS',
      'LEAF_FEATURE_DENIED',
    ].includes(code)
  )
    return 403;
  if (
    ['CONTACTS_GROUP_INVALID', 'CONTACTS_QUERY_INVALID', 'CONTACTS_CURSOR_INVALID'].includes(code)
  )
    return 400;
  return 503;
}

/** Shared project directory for same-tenant LEAF chat invitees. */
export function createProjectInviteeRouter(options: ProjectInviteeHttpOptions): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireAuth);
  router.get('/groups/:groupId/invitees', async (req, res) => {
    let active = true;
    const retire = () => {
      active = false;
    };
    req.once('aborted', retire);
    res.once('close', retire);
    const assertActive = () => {
      if (!active || req.aborted || res.destroyed) throw new FoundationError('SESSION_INVALID');
    };
    try {
      if (
        Object.keys(req.query).some((key) => !['search', 'cursor', 'includeSelf'].includes(key)) ||
        (req.query.search !== undefined && typeof req.query.search !== 'string') ||
        (req.query.cursor !== undefined && typeof req.query.cursor !== 'string') ||
        (req.query.includeSelf !== undefined && req.query.includeSelf !== 'true') ||
        (typeof req.query.search === 'string' && req.query.search.length > 100)
      ) {
        throw new FoundationError('CONTACTS_QUERY_INVALID');
      }
      const groupId = req.params.groupId;
      if (!GROUP.test(groupId) || !Number.isSafeInteger(Number(groupId)))
        throw new FoundationError('CONTACTS_GROUP_INVALID');
      assertActive();
      const owner = await options.context(req);
      const search =
        typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const includeSelf = req.query.includeSelf === 'true';
      const afterRiverUserId = parseCursor(
        typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        owner,
        groupId,
        search,
        includeSelf,
      );
      const authorizeCurrent = async () => {
        assertActive();
        const current = await options.context(req);
        if (!sameSession(current, owner)) throw new FoundationError('SESSION_INVALID');
        await options.authorizeActor(current, groupId);
        assertActive();
      };
      await authorizeCurrent();

      const [identityPage, accountPage] = await Promise.all([
        options.listIdentities(
          owner.tenantId,
          afterRiverUserId,
          PROJECT_INVITEE_PAGE_SIZE + 1,
          search,
        ),
        options.listAccounts(
          owner.tenantId,
          afterRiverUserId,
          PROJECT_INVITEE_PAGE_SIZE + 1,
          search,
        ),
      ]);
      assertActive();
      const candidates = mergeCandidates(identityPage, accountPage);
      const pageCandidates = candidates.slice(0, PROJECT_INVITEE_PAGE_SIZE);
      const hasMore =
        candidates.length > PROJECT_INVITEE_PAGE_SIZE ||
        identityPage.hasMore ||
        accountPage.hasMore;
      let coverage: ProjectInviteePage['coverage'] =
        identityPage.coverage === 'partial' || accountPage.coverage === 'partial'
          ? 'partial'
          : 'complete';

      const resolvedItems = await mapBounded(pageCandidates, 4, async (candidate) => {
        assertActive();
        if (!includeSelf && candidate.riverUserId === owner.riverUserId.toLowerCase()) return undefined;
        if (candidate.ambiguousSource) {
          coverage = 'partial';
          return undefined;
        }
        const user: NativeLeafUser | null = candidate.account
          ? {
              _id: { toString: () => candidate.account!.riverUserId },
              provider: 'leaf',
              idOnTheSource: candidate.account.leafUserId,
              tenantId: candidate.account.tenantId,
              name: candidate.account.displayName,
              email: candidate.account.email,
            }
          : await options.findNativeUser(candidate.riverUserId, {
              tenantId: owner.tenantId,
              leafUserId: candidate.leafUserId,
            });
        // Verified LEAF identities can exist before a person registers a RiverChat account.
        // Those people are outside this invite directory's scope, so omit them without treating
        // the complete tenant-bound RiverChat account list as partial.
        if (!user) return undefined;
        if (!isCurrentNativeIdentity(user, candidate, owner.tenantId)) {
          coverage = 'partial';
          return undefined;
        }
        const email =
          (typeof user.email === 'string' && user.email.trim()) ||
          candidate.identity?.email?.trim() ||
          undefined;
        const displayName =
          (typeof user.name === 'string' && user.name.trim()) ||
          candidate.identity?.displayName?.trim() ||
          email ||
          '';
        if (!displayName) {
          coverage = 'partial';
          return undefined;
        }
        if (!matchesSearch(displayName, email, search)) return undefined;

        let allowed: boolean;
        try {
          allowed = await options.verifyCandidateAccess({
            tenantId: owner.tenantId,
            riverUserId: candidate.riverUserId,
            leafUserId: candidate.leafUserId,
            groupId,
            requireIdentity: candidate.identity !== undefined,
          });
        } catch (error) {
          if (
            error instanceof FoundationError &&
            ['AMBIGUOUS_IDENTITY', 'CONTACTS_IDENTITY_MISSING', 'IDENTITY_CHANGED'].includes(
              error.code,
            )
          ) {
            coverage = 'partial';
            return undefined;
          }
          throw error;
        }
        if (!allowed) return undefined;
        const refreshedUser = await options.findNativeUser(candidate.riverUserId, {
          tenantId: owner.tenantId,
          leafUserId: candidate.leafUserId,
        });
        if (!isCurrentNativeIdentity(refreshedUser, candidate, owner.tenantId)) {
          coverage = 'partial';
          return undefined;
        }
        const refreshedEmail =
          (typeof refreshedUser.email === 'string' && refreshedUser.email.trim()) ||
          candidate.identity?.email?.trim() ||
          undefined;
        const refreshedDisplayName =
          (typeof refreshedUser.name === 'string' && refreshedUser.name.trim()) ||
          candidate.identity?.displayName?.trim() ||
          refreshedEmail ||
          '';
        if (!refreshedDisplayName) {
          coverage = 'partial';
          return undefined;
        }
        if (!matchesSearch(refreshedDisplayName, refreshedEmail, search)) return undefined;
        return {
          userId: candidate.riverUserId,
          displayName: refreshedDisplayName,
          ...(refreshedEmail ? { email: refreshedEmail } : {}),
        };
      });
      const items = resolvedItems.filter((item): item is ProjectInvitee => item !== undefined);

      await authorizeCurrent();
      if (coverage === 'partial') {
        throw new FoundationError('CONTACTS_DIRECTORY_INCOMPLETE');
      }
      const lastCandidate = pageCandidates[pageCandidates.length - 1];
      if (hasMore && !lastCandidate) throw new FoundationError('CONTACTS_DIRECTORY_PAGE_INVALID');
      const response: ProjectInviteePage = {
        groupId,
        items,
        coverage,
        hasMore,
        nextCursor:
          hasMore && lastCandidate
            ? encodeCursor({
                version: 1,
                tenantId: owner.tenantId,
                groupId,
                actorRiverUserId: owner.riverUserId,
                search,
                includeSelf,
                afterRiverUserId: lastCandidate.riverUserId,
              })
            : null,
      };
      assertActive();
      res.json(response);
    } catch (error) {
      const code = error instanceof FoundationError ? error.code : 'CONTACTS_DIRECTORY_FAILED';
      options.reportFailure(code);
      if (!res.destroyed && !res.headersSent)
        res.status(failureStatus(code)).json({ success: false, error_code: code });
    } finally {
      req.removeListener('aborted', retire);
      res.removeListener('close', retire);
    }
  });
  return router;
}
