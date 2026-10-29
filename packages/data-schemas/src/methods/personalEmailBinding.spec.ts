import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPersonalEmailBindingModel } from '~/models/personalEmailBinding';
import { createPersonalEmailBindingMethods } from './personalEmailBinding';
import { tenantStorage } from '~/config/tenantContext';

describe('personal email binding storage', () => {
  let mongo: MongoMemoryServer;
  let methods: ReturnType<typeof createPersonalEmailBindingMethods>;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createPersonalEmailBindingModel(mongoose);
    methods = createPersonalEmailBindingMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
    delete mongoose.models.PersonalEmailBinding;
  });

  it('enforces a single owner across tenants and isolates owner lookups', async () => {
    const binding = {
      tenantId: 'tenant-a',
      ownerId: 'user-a',
      serverKey: 'https://cloud.example/api',
      nextcloudUserId: 'nc-user',
      encryptedCredential: 'ciphertext',
    };
    const first = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.assignPersonalEmailBinding(binding),
    );
    expect(first).toBe('created');
    const conflict = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
      methods.assignPersonalEmailBinding({ ...binding, tenantId: 'tenant-b', ownerId: 'user-b' }),
    );
    expect(conflict).toBe('conflict');
    expect(
      await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
        methods.findPersonalEmailBinding('tenant-b', 'user-b'),
      ),
    ).toBeNull();
    expect(
      await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
        methods.findPersonalEmailBinding('tenant-a', 'user-a'),
      ),
    ).toMatchObject(binding);
    expect(
      await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
        methods.findPersonalEmailBinding('tenant-a', 'user-b'),
      ),
    ).toBeNull();
  });

  it('rejects missing tenant or owner instead of writing a binding', async () => {
    await expect(
      methods.assignPersonalEmailBinding({
        tenantId: '',
        ownerId: 'user-a',
        serverKey: 'https://cloud.example/api',
        nextcloudUserId: 'nc-user',
        encryptedCredential: 'ciphertext',
      }),
    ).rejects.toThrow('PERSONAL_EMAIL_BINDING_INPUT_INVALID');
  });

  it('removes only the exact tenant, owner and Nextcloud identity before reassignment', async () => {
    const binding = { tenantId: 'tenant-remove', ownerId: 'old-owner', serverKey: 'https://cloud.example/api', nextcloudUserId: 'nc-remove', encryptedCredential: 'ciphertext' };
    await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.assignPersonalEmailBinding(binding));
    expect(await tenantStorage.run({ tenantId: 'other-tenant' }, () => methods.removePersonalEmailBinding('other-tenant', binding.ownerId, binding.nextcloudUserId))).toBe(false);
    expect(await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.removePersonalEmailBinding(binding.tenantId, binding.ownerId, 'wrong-id'))).toBe(false);
    expect(await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.findPersonalEmailBinding(binding.tenantId, binding.ownerId))).toMatchObject(binding);
    expect(await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.removePersonalEmailBinding(binding.tenantId, binding.ownerId, binding.nextcloudUserId))).toBe(true);
    expect(await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.assignPersonalEmailBinding({ ...binding, ownerId: 'new-owner' }))).toBe('created');
    expect(await tenantStorage.run({ tenantId: binding.tenantId }, () => methods.findPersonalEmailBinding(binding.tenantId, binding.ownerId))).toBeNull();
  });

  it('rotates ciphertext only for the same tenant, owner, server and verified user', async () => {
    const binding = { tenantId: 'tenant-e', ownerId: 'user-e', serverKey: 'https://cloud.example/api', nextcloudUserId: 'nc-e', encryptedCredential: 'ciphertext-one' };
    await tenantStorage.run({ tenantId: 'tenant-e' }, () => methods.assignPersonalEmailBinding(binding));
    await tenantStorage.run({ tenantId: 'tenant-e' }, () => methods.assignPersonalEmailBinding({ ...binding, encryptedCredential: 'ciphertext-two' }));
    const found = await tenantStorage.run({ tenantId: 'tenant-e' }, () => methods.findPersonalEmailBinding('tenant-e', 'user-e'));
    expect(found?.encryptedCredential).toBe('ciphertext-two');
    expect(await tenantStorage.run({ tenantId: 'tenant-e' }, () => methods.assignPersonalEmailBinding({ ...binding, nextcloudUserId: 'other-nc' }))).toBe('conflict');
  });

  it('allows only one of two concurrent tenants to claim the same verified identity', async () => {
    const binding = {
      tenantId: 'tenant-c',
      ownerId: 'user-c',
      serverKey: 'https://cloud.example/api',
      nextcloudUserId: 'concurrent-user',
      encryptedCredential: 'ciphertext',
    };
    const results = await Promise.all([
      tenantStorage.run({ tenantId: 'tenant-c' }, () =>
        methods.assignPersonalEmailBinding(binding),
      ),
      tenantStorage.run({ tenantId: 'tenant-d' }, () =>
        methods.assignPersonalEmailBinding({ ...binding, tenantId: 'tenant-d', ownerId: 'user-d' }),
      ),
    ]);
    expect(results.sort()).toEqual(['conflict', 'created']);
  });
});
