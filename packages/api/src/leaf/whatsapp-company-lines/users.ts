import type {
  VerifiedLeafTenantUserRecord,
  WhatsAppTenantPlatformIdentity,
} from '@librechat/data-schemas';

export type WhatsAppCompanyLineAdminUserRecord = VerifiedLeafTenantUserRecord;

export interface WhatsAppCompanyLineAdminUser {
  readonly platformUserId: string;
  readonly displayName: string;
  readonly role: string | null;
}

interface WhatsAppCompanyLineAdminUserQuery {
  readonly search: string | null;
  readonly offset: number;
  readonly limit: number;
}

interface WhatsAppCompanyLineAdminUserDirectoryInput extends WhatsAppCompanyLineAdminUserQuery {
  readonly tenantId: string;
  readonly identities: readonly WhatsAppTenantPlatformIdentity[];
}

export type ListVerifiedLeafTenantUsers = (
  input: WhatsAppCompanyLineAdminUserDirectoryInput,
) => Promise<readonly VerifiedLeafTenantUserRecord[]>;

/** Validates and returns the plain records exposed by the administrator's user directory. */
export function mapWhatsAppCompanyLineAdminUsers(
  users: readonly WhatsAppCompanyLineAdminUserRecord[],
): WhatsAppCompanyLineAdminUser[] {
  return users.map((user) => {
    const { platformUserId, displayName, role } = user;
    if (
      typeof platformUserId !== 'string' ||
      platformUserId.length === 0 ||
      platformUserId.trim() !== platformUserId ||
      typeof displayName !== 'string' ||
      displayName.length === 0 ||
      displayName.trim() !== displayName
    ) {
      throw new Error('Platform user directory record is invalid');
    }
    if (role !== null && typeof role !== 'string') {
      throw new Error('Platform user role record is invalid');
    }
    return { platformUserId, displayName, role };
  });
}

/** Builds the administrator's user lookup and assignment checks from the verified identity port. */
export function createWhatsAppCompanyLineAdminUserResolvers(
  listVerifiedLeafTenantUsers: ListVerifiedLeafTenantUsers,
): {
  isEligiblePlatformUser: (
    context: { readonly tenantId: string },
    identity: WhatsAppTenantPlatformIdentity,
  ) => Promise<boolean>;
  listEligiblePlatformUsers: (
    context: { readonly tenantId: string },
    identities: readonly WhatsAppTenantPlatformIdentity[],
    query: WhatsAppCompanyLineAdminUserQuery,
  ) => Promise<readonly WhatsAppCompanyLineAdminUser[]>;
} {
  return {
    isEligiblePlatformUser: async (context, identity) => {
      const users = await listVerifiedLeafTenantUsers({
        tenantId: context.tenantId,
        identities: [identity],
        search: null,
        offset: 0,
        limit: 1,
      });
      return mapWhatsAppCompanyLineAdminUsers(users).some(
        (user) => user.platformUserId === identity.riverUserId,
      );
    },
    listEligiblePlatformUsers: async (context, identities, query) => {
      const users = await listVerifiedLeafTenantUsers({
        tenantId: context.tenantId,
        identities,
        ...query,
      });
      return mapWhatsAppCompanyLineAdminUsers(users);
    },
  };
}
