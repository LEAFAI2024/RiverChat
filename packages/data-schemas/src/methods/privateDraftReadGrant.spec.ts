import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateDraftReadGrantStore } from './privateDraftReadGrant';
import { tenantStorage } from '~/config/tenantContext';

const scope = {
  tenantId: 'tenant-a',
  userId: 'owner',
  sessionId: 'session',
  projectId: 'project',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 7,
  uidValidity: 13,
};
const proof = { ticketHash: 'a'.repeat(64), sessionHash: 'b'.repeat(64) };
const asOwner = <T>(fn: () => Promise<T>) => tenantStorage.run(scope, fn);

describe('private draft read grant store', () => {
  let server: MongoMemoryServer;
  let store: ReturnType<typeof createPrivateDraftReadGrantStore>;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    store = createPrivateDraftReadGrantStore(mongoose.connection);
  });
  beforeEach(async () => {
    if (!mongoose.connection.db) throw new Error('database unavailable');
    await mongoose.connection.db.collection('private_email_draft_read_grants').deleteMany({});
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });
  const arm = () => store.arm(scope, proof, new Date(Date.now() + 60_000));

  it('allows exactly one concurrent consume and stores no raw actor session', async () => {
    await asOwner(async () => {
      await arm();
      const indexes = await mongoose.connection
        .db!.collection('private_email_draft_read_grants')
        .indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'private_email_draft_read_expiry',
            expireAfterSeconds: 0,
          }),
        ]),
      );
      const stored = await mongoose.connection
        .db!.collection('private_email_draft_read_grants')
        .findOne({});
      expect(JSON.stringify(stored)).not.toContain('"sessionId"');
      expect(
        (await Promise.all([store.consume(scope, proof), store.consume(scope, proof)])).sort(),
      ).toEqual([false, true]);
    });
  });
  it.each([
    'projectId',
    'sessionId',
    'mailboxId',
    'mailboxRevision',
    'folder',
    'uid',
    'uidValidity',
  ] as const)('rejects changed %s', async (field) => {
    await asOwner(async () => {
      await arm();
      const changed = { ...scope, [field]: typeof scope[field] === 'number' ? 99 : 'other' };
      expect(await store.consume(changed, proof)).toBe(false);
      expect(await store.consume(scope, proof)).toBe(true);
    });
  });
  it('rejects another owner or tenant and enforces current tenant context', async () => {
    await asOwner(async () => {
      await arm();
      await expect(store.consume({ ...scope, userId: 'other' }, proof)).rejects.toThrow(
        'EMAIL_DRAFT_READ_SCOPE_MISMATCH',
      );
      await expect(store.consume({ ...scope, tenantId: 'other' }, proof)).rejects.toThrow(
        'EMAIL_DRAFT_READ_SCOPE_MISMATCH',
      );
    });
    const other = { ...scope, userId: 'other' };
    expect(await tenantStorage.run(other, () => store.consume(other, proof))).toBe(false);
  });
  it('rejects a revoked grant and an expired grant', async () => {
    await asOwner(async () => {
      await arm();
      expect(await store.revoke(scope, proof)).toBe(true);
      expect(await store.consume(scope, proof)).toBe(false);
      await arm();
      await mongoose.connection
        .db!.collection<{ _id: string; expiresAt: Date }>('private_email_draft_read_grants')
        .updateOne({ _id: proof.ticketHash }, { $set: { expiresAt: new Date(0) } });
      expect(await store.consume(scope, proof)).toBe(false);
    });
  });
});
