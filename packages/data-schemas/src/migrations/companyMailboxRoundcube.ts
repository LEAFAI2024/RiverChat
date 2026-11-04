import type { Connection } from 'mongoose';

const OBSOLETE_CONNECTION_FIELDS = [
  'imapHost',
  'imapPort',
  'imapSecure',
  'smtpHost',
  'smtpPort',
  'smtpSecure',
  'connectionIdentity',
] as const;
const ROUNDCUBE_CONFIG_VERSION = 1;
const LEGACY_ROUNDCUBE_CONFIG_VERSION = {
  $or: [{ roundcubeConfigVersion: { $exists: false } }, { roundcubeConfigVersion: null }],
};

/** Require the operator to name the exact connected database before allowing writes. */
export function assertCompanyMailboxMigrationTarget(
  connection: Pick<Connection, 'readyState' | 'name' | 'db'>,
  expectedDatabaseName: string,
): string {
  if (connection.readyState !== 1 || !connection.db || !connection.name) {
    throw new Error('COMPANY_MAILBOX_MIGRATION_DATABASE_UNAVAILABLE');
  }
  if (!expectedDatabaseName.trim() || connection.name !== expectedDatabaseName.trim()) {
    throw new Error('COMPANY_MAILBOX_MIGRATION_TARGET_MISMATCH');
  }
  return connection.name;
}

export interface CompanyMailboxRoundcubeMigrationResult {
  pending: number;
  updated: number;
  dryRun: boolean;
}

/**
 * Removes legacy transport settings and marks those credentials for Roundcube re-verification.
 * Only rows without a Roundcube version are legacy. Unknown future versions are left untouched.
 */
export async function migrateCompanyMailboxesToRoundcube(
  connection: Connection,
  options: { dryRun?: boolean } = {},
): Promise<CompanyMailboxRoundcubeMigrationResult> {
  const collection = connection.db!.collection('companymailboxes');
  const filter = {
    $and: [
      LEGACY_ROUNDCUBE_CONFIG_VERSION,
      { $or: OBSOLETE_CONNECTION_FIELDS.map((field) => ({ [field]: { $exists: true } })) },
    ],
  };
  const pending = await collection.countDocuments(filter);
  if (options.dryRun) return { pending, updated: 0, dryRun: true };

  const unset = Object.fromEntries(OBSOLETE_CONNECTION_FIELDS.map((field) => [field, 1]));
  const result = await collection.updateMany(filter, {
    $unset: unset,
    $set: { connectionVerified: false, roundcubeConfigVersion: ROUNDCUBE_CONFIG_VERSION },
  });
  return { pending, updated: result.modifiedCount, dryRun: false };
}
