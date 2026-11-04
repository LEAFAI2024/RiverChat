import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Connection } from 'mongoose';
import {
  assertCompanyMailboxMigrationTarget,
  migrateCompanyMailboxesToRoundcube,
} from './companyMailboxRoundcube';

describe('company mailbox Roundcube migration', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    connection = mongoose.connection;
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    await connection.db!.collection('companymailboxes').deleteMany({});
  });

  it('dry-runs before removing obsolete connection settings', async () => {
    const collection = connection.db!.collection('companymailboxes');
    const _id = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id,
      tenantId: 'tenant-a',
      emailAddress: 'team@example.test',
      imapHost: 'imap.example.test',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.example.test',
      smtpPort: 465,
      smtpSecure: true,
      connectionIdentity: { username: 'team@example.test' },
      connectionVerified: true,
    });
    const identityOnlyId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id: identityOnlyId,
      tenantId: 'tenant-a',
      emailAddress: 'legacy-identity@example.test',
      connectionIdentity: {
        username: 'legacy-identity@example.test',
        storageHost: 'mail.example.test',
        storagePort: 993,
        storageSecurity: 'ssl',
      },
      connectionVerified: true,
    });
    const nullVersionId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id: nullVersionId,
      tenantId: 'tenant-a',
      emailAddress: 'null-version@example.test',
      roundcubeConfigVersion: null,
      imapHost: 'imap.example.test',
      active: true,
      connectionVerified: true,
    });
    const inactiveId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id: inactiveId,
      tenantId: 'tenant-a',
      emailAddress: 'inactive@example.test',
      smtpHost: 'smtp.example.test',
      active: false,
      connectionVerified: true,
    });
    const futureVersionId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id: futureVersionId,
      tenantId: 'tenant-a',
      emailAddress: 'future-version@example.test',
      connectionIdentity: { username: 'future-version@example.test' },
      connectionVerified: true,
      roundcubeConfigVersion: 2,
    });
    const currentId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      _id: currentId,
      tenantId: 'tenant-a',
      emailAddress: 'current@example.test',
      connectionIdentity: {
        username: 'current@example.test',
        storageHost: 'mail.example.test',
        storagePort: 993,
        storageSecurity: 'ssl',
      },
      connectionVerified: true,
      roundcubeConfigVersion: 1,
    });

    await expect(migrateCompanyMailboxesToRoundcube(connection, { dryRun: true })).resolves.toEqual(
      {
        pending: 4,
        updated: 0,
        dryRun: true,
      },
    );
    expect(await collection.findOne({ _id })).toMatchObject({
      imapHost: 'imap.example.test',
      smtpHost: 'smtp.example.test',
      connectionVerified: true,
    });
    expect(await collection.findOne({ _id: identityOnlyId })).toHaveProperty('connectionIdentity');

    await expect(migrateCompanyMailboxesToRoundcube(connection)).resolves.toEqual({
      pending: 4,
      updated: 4,
      dryRun: false,
    });
    const migrated = await collection.findOne({ _id });
    expect(migrated).toMatchObject({ tenantId: 'tenant-a', connectionVerified: false });
    expect(migrated).not.toHaveProperty('imapHost');
    expect(migrated).not.toHaveProperty('imapPort');
    expect(migrated).not.toHaveProperty('imapSecure');
    expect(migrated).not.toHaveProperty('smtpHost');
    expect(migrated).not.toHaveProperty('smtpPort');
    expect(migrated).not.toHaveProperty('smtpSecure');
    expect(migrated).not.toHaveProperty('connectionIdentity');
    const identityOnlyMigrated = await collection.findOne({ _id: identityOnlyId });
    expect(identityOnlyMigrated).toMatchObject({
      emailAddress: 'legacy-identity@example.test',
      connectionVerified: false,
      roundcubeConfigVersion: 1,
    });
    expect(identityOnlyMigrated).not.toHaveProperty('connectionIdentity');
    expect(await collection.findOne({ _id: nullVersionId })).toMatchObject({
      emailAddress: 'null-version@example.test',
      connectionVerified: false,
      roundcubeConfigVersion: 1,
    });
    expect(await collection.findOne({ _id: inactiveId })).toMatchObject({
      emailAddress: 'inactive@example.test',
      active: false,
      connectionVerified: false,
      roundcubeConfigVersion: 1,
    });
    expect(await collection.findOne({ _id: futureVersionId })).toMatchObject({
      emailAddress: 'future-version@example.test',
      connectionVerified: true,
      roundcubeConfigVersion: 2,
    });
    expect(await collection.findOne({ _id: futureVersionId })).toHaveProperty('connectionIdentity');
    expect(await collection.findOne({ _id: currentId })).toMatchObject({
      emailAddress: 'current@example.test',
      connectionVerified: true,
      roundcubeConfigVersion: 1,
    });
    expect(await collection.findOne({ _id: currentId })).toHaveProperty('connectionIdentity');
    await expect(migrateCompanyMailboxesToRoundcube(connection)).resolves.toEqual({
      pending: 0,
      updated: 0,
      dryRun: false,
    });
  });

  it('requires the exact connected database name before migration writes', () => {
    expect(assertCompanyMailboxMigrationTarget(connection, connection.name)).toBe(connection.name);
    expect(() => assertCompanyMailboxMigrationTarget(connection, 'different-database')).toThrow(
      'COMPANY_MAILBOX_MIGRATION_TARGET_MISMATCH',
    );
    expect(() =>
      assertCompanyMailboxMigrationTarget(
        { readyState: 0, name: connection.name, db: undefined },
        connection.name,
      ),
    ).toThrow('COMPANY_MAILBOX_MIGRATION_DATABASE_UNAVAILABLE');
  });
});
