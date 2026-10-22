import {
  PermissionBits,
  PermissionTypes,
  Permissions,
  ResourceType,
} from 'librechat-data-provider';

type Actor = { tenantId: string; userId: string };
type NativeUser = {
  provider?: string;
  tenantId?: string;
  idOnTheSource?: string;
  role?: string;
};
type Agent = { _id?: string | { toString(): string }; tenantId?: string };
type Role = { permissions?: Record<string, Record<string, boolean> | undefined> };

export interface WorkHandoffAuthorityDependencies {
  tenantStorage: {
    run<T>(scope: Actor, callback: () => Promise<T>): Promise<T>;
  };
  findUser: (query: { _id: string; tenantId: string }) => Promise<NativeUser | null>;
  getAgent: (query: { id: string; tenantId: string }) => Promise<Agent | null>;
  getRoleByName: (role: string) => Promise<Role | null>;
  getUserPrincipals: (request: {
    userId: string;
    role: string;
    idOnTheSource: string;
  }) => Promise<Array<{ principalType: string; principalId?: string | { toString(): string } }>>;
  hasPermission: (
    principals: Array<{ principalType: string; principalId?: string | { toString(): string } }>,
    resourceType: typeof ResourceType.AGENT,
    resourceId: string,
    requiredPermission: typeof PermissionBits.VIEW,
  ) => Promise<boolean>;
}

function isBoundLeafUser(
  user: NativeUser | null,
  actor: Actor,
): user is NativeUser & {
  tenantId: string;
  idOnTheSource: string;
  role: string;
} {
  return (
    user?.provider === 'leaf' &&
    user.tenantId === actor.tenantId &&
    typeof user.idOnTheSource === 'string' &&
    user.idOnTheSource.length > 0 &&
    typeof user.role === 'string' &&
    user.role.length > 0
  );
}

export function createWorkHandoffAuthority(deps: WorkHandoffAuthorityDependencies): {
  findRecipient: (
    tenantId: string,
    userId: string,
  ) => Promise<{ tenantId: string; provider: 'leaf'; leafUserId: string } | null>;
  canUseAgent: (actor: Actor, agentId: string) => Promise<boolean>;
} {
  const readUser = (actor: Actor): Promise<NativeUser | null> =>
    deps.findUser({ _id: actor.userId, tenantId: actor.tenantId });

  return {
    findRecipient: (tenantId, userId) =>
      deps.tenantStorage.run({ tenantId, userId }, async () => {
        const user = await readUser({ tenantId, userId });
        return isBoundLeafUser(user, { tenantId, userId })
          ? { tenantId: user.tenantId, provider: 'leaf', leafUserId: user.idOnTheSource }
          : null;
      }),
    canUseAgent: (actor, agentId) =>
      deps.tenantStorage.run(actor, async () => {
        const user = await readUser(actor);
        if (!isBoundLeafUser(user, actor)) return false;
        const [role, agent] = await Promise.all([
          deps.getRoleByName(user.role),
          deps.getAgent({ id: agentId, tenantId: actor.tenantId }),
        ]);
        if (role?.permissions?.[PermissionTypes.AGENTS]?.[Permissions.USE] !== true) return false;
        const resourceId = agent?._id?.toString();
        if (!resourceId || agent?.tenantId !== actor.tenantId) return false;
        const principals = await deps.getUserPrincipals({
          userId: actor.userId,
          role: user.role,
          idOnTheSource: user.idOnTheSource,
        });
        if (principals.length === 0) return false;
        return deps.hasPermission(principals, ResourceType.AGENT, resourceId, PermissionBits.VIEW);
      }),
  };
}
