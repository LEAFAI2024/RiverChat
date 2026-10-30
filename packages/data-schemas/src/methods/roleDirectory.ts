import { SystemRoles } from 'librechat-data-provider';
import type { TUserRoleDirectoryConfig } from 'librechat-data-provider';
import { getTenantId, tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export type UserRoleDirectory = TUserRoleDirectoryConfig;

export type UserRoleDirectoryReader = () => Promise<UserRoleDirectory | undefined>;

/** Definition scope only. Never use this resolver to query users or their content. */
export function createRoleDirectory(read?: UserRoleDirectoryReader): {
  resolve: (
    name: string,
    identity?: { tenantId: string | undefined },
  ) => Promise<string | undefined>;
  run: <T>(
    name: string,
    operation: () => Promise<T>,
    identity?: { tenantId: string | undefined },
  ) => Promise<T>;
  key: (name: string) => Promise<string>;
  mapped: (name: string) => Promise<boolean>;
  listFilter: () => Promise<Record<string, unknown>>;
} {
  async function resolve(
    name: string,
    identity?: { tenantId: string | undefined },
  ): Promise<string | undefined> {
    const identityTenant = identity ? identity.tenantId : getTenantId();
    if (![SystemRoles.USER, SystemRoles.ADMIN].includes(name as SystemRoles) || !read)
      return identityTenant;
    const policy = await read();
    if (!policy) return identityTenant;
    if (!policy.tenantId.trim() || policy.tenantId === SYSTEM_TENANT_ID) {
      throw new Error('USER_ROLE_DIRECTORY_INVALID');
    }
    if (identityTenant === policy.tenantId) return policy.tenantId;
    if (
      policy.includeLegacyUnscoped &&
      (identityTenant === undefined || identityTenant === SYSTEM_TENANT_ID)
    ) {
      return policy.tenantId;
    }
    return identityTenant;
  }

  async function run<T>(
    name: string,
    operation: () => Promise<T>,
    identity?: { tenantId: string | undefined },
  ): Promise<T> {
    const tenantId = await resolve(name, identity);
    if (tenantId === getTenantId()) return operation();
    return tenantStorage.run({ ...tenantStorage.getStore(), tenantId }, operation);
  }

  async function key(name: string): Promise<string> {
    const tenantId = await resolve(name);
    return tenantId && tenantId !== SYSTEM_TENANT_ID ? `${name}:${tenantId}` : name;
  }

  async function mapped(name: string): Promise<boolean> {
    if (![SystemRoles.USER, SystemRoles.ADMIN].includes(name as SystemRoles) || !read) return false;
    const policy = await read();
    if (!policy) return false;
    const tenantId = await resolve(name);
    return tenantId === policy.tenantId;
  }

  async function listFilter(): Promise<Record<string, unknown>> {
    const current = getTenantId();
    const canonical = await resolve(SystemRoles.USER);
    if (canonical === current || canonical === undefined || canonical === SYSTEM_TENANT_ID) {
      return {};
    }
    // Retire only the base duplicates; other tenant definitions remain visible.
    return { $nor: [{ name: { $in: [SystemRoles.USER, SystemRoles.ADMIN] }, tenantId: null }] };
  }

  return { resolve, run, key, mapped, listFilter };
}
