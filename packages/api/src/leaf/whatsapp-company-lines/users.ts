export interface WhatsAppCompanyLineAdminUserRecord {
  readonly _id?: string | { toString(): string } | null;
  readonly name?: string | number | boolean | object | null;
  readonly role?: string | number | boolean | object | null;
}

export interface WhatsAppCompanyLineAdminUser {
  readonly platformUserId: string;
  readonly displayName: string;
  readonly role: string | null;
}

/** Converts persisted platform users into the plain records exposed by the admin directory. */
export function mapWhatsAppCompanyLineAdminUsers(
  users: readonly WhatsAppCompanyLineAdminUserRecord[],
): WhatsAppCompanyLineAdminUser[] {
  return users.map((user) => {
    const platformUserId =
      typeof user._id === 'string' ? user._id : (user._id?.toString() ?? null);
    if (
      typeof platformUserId !== 'string' ||
      platformUserId.length === 0 ||
      typeof user.name !== 'string' ||
      user.name.length === 0 ||
      user.name.trim() !== user.name
    ) {
      throw new Error('Platform user directory record is invalid');
    }
    if (user.role !== null && user.role !== undefined && typeof user.role !== 'string') {
      throw new Error('Platform user role record is invalid');
    }
    return {
      platformUserId,
      displayName: user.name,
      role: typeof user.role === 'string' ? user.role : null,
    };
  });
}
