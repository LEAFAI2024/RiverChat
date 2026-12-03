import mongoose from 'mongoose';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { CapabilityCatalogDescriptor } from 'librechat-data-provider';
import { createCapabilityCatalogMethods } from './capabilityCatalog';
import { tenantStorage } from '../config/tenantContext';

const uri = process.env.CAPABILITY_CATALOG_TEST_MONGO_URI;
if (uri !== 'mongodb://127.0.0.1:27017/capability_catalog_test?replicaSet=capability_catalog_rs')
  throw new Error('Dedicated isolated catalog replica set required');
const descriptor: CapabilityCatalogDescriptor = {
  moduleId: 'contacts',
  sourceKind: 'mcp',
  sourceRef: 'source-a',
  name: 'find_contact',
  callRef: 'tool/find_contact',
  category: 'contacts',
  keywords: ['people', 'phone'],
  description: 'Find a contact',
  inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
  outputSchema: { type: 'object' },
  enabled: true,
  revision: 'v1',
};
const owner = <T>(fn: () => Promise<T>, tenantId = 'tenant-a') =>
  tenantStorage.run({ tenantId, userId: 'user-a' }, fn);
const store = () => createCapabilityCatalogMethods(mongoose);
before(async () => {
  await mongoose.connect(uri);
});
beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await store().initializeIndexes();
  await owner(async () => {
    assert.ok(
      (
        await store().publishModule(
          'tenant-a',
          'user-a',
          {
            moduleId: 'contacts',
            name: 'Contacts',
            description: 'Contact tools',
            enabled: true,
            revision: 'v1',
          },
          null,
        )
      ).ok,
    );
  });
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('same-tenant source/name uniqueness, CAS update, real category and keyword search', () =>
  owner(async () => {
    const methods = store();
    const published = await methods.publish('tenant-a', 'user-a', descriptor, null);
    assert.ok(published.ok);
    assert.equal(published.value.version, 1);
    assert.equal((await methods.publish('tenant-a', 'user-a', descriptor, null)).ok, false);
    const api = {
      ...descriptor,
      sourceKind: 'api' as const,
      sourceRef: 'source-b',
      name: 'open_file',
      callRef: '/file/open',
      category: 'files',
      keywords: ['documents'],
      description: 'Open a file',
    };
    assert.ok((await methods.publish('tenant-a', 'user-a', api, null)).ok);
    assert.equal((await methods.listManagedKeys('tenant-a', 'user-a')).length, 2);
    const definitions = await methods.readMany('tenant-a', 'user-a', [descriptor, api]);
    assert.deepEqual(
      new Set(definitions.map((item) => item.descriptor.name)),
      new Set([descriptor.name, api.name]),
    );
    assert.deepEqual(
      await methods.readMany('tenant-a', 'user-a', [{ ...descriptor, sourceKind: 'api' }]),
      [],
    );
    const allowed = [descriptor, api].map(({ sourceKind, sourceRef, name }) => ({
      sourceKind,
      sourceRef,
      name,
    }));
    const found = await methods.list(
      'tenant-a',
      'user-a',
      { category: 'contacts', keyword: 'PeOpLe', limit: 10 },
      allowed,
    );
    assert.deepEqual(
      found.entries.map((item) => item.descriptor),
      [descriptor],
    );
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { keyword: '.*', limit: 10 }, allowed)).entries
        .length,
      0,
    );
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { category: 'files', limit: 10 }, allowed)).entries
        .length,
      1,
    );
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { category: 'files', limit: 10 }, [allowed[0]]))
        .entries.length,
      0,
    );
    assert.equal(
      (
        await methods.list('tenant-a', 'user-a', { limit: 10 }, [
          { ...allowed[0], sourceKind: 'api' },
        ])
      ).entries.length,
      0,
    );
    assert.equal(
      (await methods.publish('tenant-a', 'user-a', { ...descriptor, sourceKind: 'api' }, 1)).ok,
      false,
    );
    assert.equal(
      (
        await methods.publish(
          'tenant-a',
          'user-a',
          { ...descriptor, enabled: false, revision: 'v2' },
          2,
        )
      ).ok,
      false,
    );
    const disabled = await methods.publish(
      'tenant-a',
      'user-a',
      { ...descriptor, enabled: false, revision: 'v2' },
      1,
    );
    assert.ok(disabled.ok);
    assert.equal(disabled.value.version, 2);
    assert.deepEqual(await methods.listManagedKeys('tenant-a', 'user-a'), [
      { sourceKind: 'api', sourceRef: api.sourceRef, name: api.name },
    ]);
    assert.deepEqual(await methods.readMany('tenant-a', 'user-a', [descriptor]), []);
    const reread = await store().read('tenant-a', 'user-a', descriptor);
    assert.equal(reread?.version, 2);
    assert.equal(reread?.descriptor.enabled, false);
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { category: 'contacts', limit: 10 }, allowed))
        .entries.length,
      0,
    );
  }));

test('tenant and actor scopes are enforced on reads and writes', async () => {
  await owner(async () => {
    assert.ok((await store().publish('tenant-a', 'user-a', descriptor, null)).ok);
  });
  await owner(async () => {
    assert.equal(
      (await store().list('tenant-b', 'user-a', { limit: 10 }, [descriptor])).entries.length,
      0,
    );
    await assert.rejects(store().list('tenant-a', 'user-a', { limit: 10 }, [descriptor]));
    await assert.rejects(store().publish('tenant-b', 'other-user', descriptor, null));
  }, 'tenant-b');
});

test('verified absent tenant is distinct from a tenant and from missing request context', async () => {
  const methods = store();
  await tenantStorage.run({ userId: 'user-a' }, async () => {
    assert.ok(
      (
        await methods.publishModule(
          undefined,
          'user-a',
          {
            moduleId: 'contacts',
            name: 'Contacts',
            description: 'Contact tools',
            enabled: true,
            revision: 'v1',
          },
          null,
        )
      ).ok,
    );
    assert.ok((await methods.publish(undefined, 'user-a', descriptor, null)).ok);
    assert.equal(
      (await methods.read(undefined, 'user-a', descriptor))?.descriptor.name,
      descriptor.name,
    );
    assert.deepEqual(await methods.listManagedKeys(undefined, 'user-a'), [
      {
        sourceKind: descriptor.sourceKind,
        sourceRef: descriptor.sourceRef,
        name: descriptor.name,
      },
    ]);
    await assert.rejects(methods.read('__SYSTEM__', 'user-a', descriptor));
  });
  await owner(async () => {
    assert.equal(await methods.read('tenant-a', 'user-a', descriptor), null);
    assert.deepEqual(await methods.listManagedKeys('tenant-a', 'user-a'), []);
    assert.ok((await methods.publish('tenant-a', 'user-a', descriptor, null)).ok);
  });
  await tenantStorage.run({ userId: 'user-a' }, async () => {
    assert.equal((await methods.read(undefined, 'user-a', descriptor))?.version, 1);
  });
  await assert.rejects(methods.read(undefined, 'user-a', descriptor));
});

test('unknown modules cannot receive tools and disabled modules do not expose tools', () =>
  owner(async () => {
    const methods = store();
    assert.deepEqual(
      await methods.publish('tenant-a', 'user-a', { ...descriptor, moduleId: 'missing' }, null),
      { ok: false, error: { code: 'CAPABILITY_CATALOG_MODULE_NOT_FOUND' } },
    );
    assert.ok((await methods.publish('tenant-a', 'user-a', descriptor, null)).ok);
    assert.ok(
      (
        await methods.publishModule(
          'tenant-a',
          'user-a',
          {
            moduleId: 'other',
            name: 'Other',
            description: 'Other tools',
            enabled: true,
            revision: 'v1',
          },
          null,
        )
      ).ok,
    );
    assert.deepEqual(
      await methods.publish('tenant-a', 'user-a', { ...descriptor, moduleId: 'other' }, 1),
      { ok: false, error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } },
    );
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { moduleId: 'contacts', limit: 10 }, [descriptor]))
        .entries.length,
      1,
    );
    assert.ok(
      (
        await methods.publishModule(
          'tenant-a',
          'user-a',
          {
            moduleId: 'contacts',
            name: 'Contacts',
            description: 'Contact tools',
            enabled: false,
            revision: 'v2',
          },
          1,
        )
      ).ok,
    );
    assert.equal(
      (await methods.list('tenant-a', 'user-a', { moduleId: 'contacts', limit: 10 }, [descriptor]))
        .entries.length,
      0,
    );
    assert.deepEqual(await methods.readMany('tenant-a', 'user-a', [descriptor]), []);
    assert.equal(
      (await methods.read('tenant-a', 'user-a', descriptor))?.descriptor.name,
      descriptor.name,
    );
  }));

test('module registration preserves identity and uses version conflicts rather than overwriting', () =>
  owner(async () => {
    const methods = store();
    const original = await methods.readModule('tenant-a', 'user-a', 'contacts');
    assert.ok(original);
    assert.equal(original.version, 1);
    assert.equal((await methods.listModules('tenant-a', 'user-a')).length, 1);
    const changed = { ...original.module, description: 'Updated contact tools', revision: 'v2' };
    assert.ok((await methods.publishModule('tenant-a', 'user-a', changed, 1)).ok);
    assert.deepEqual(await methods.publishModule('tenant-a', 'user-a', original.module, 1), {
      ok: false,
      error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' },
    });
    assert.equal(
      (await methods.readModule('tenant-a', 'user-a', 'contacts'))?.module.revision,
      'v2',
    );
  }));

test('authorization selection is applied before pagination', () =>
  owner(async () => {
    const methods = store();
    const tools = ['a', 'b', 'c'].map((name) => ({ ...descriptor, name }));
    for (const tool of tools)
      assert.ok((await methods.publish('tenant-a', 'user-a', tool, null)).ok);
    const allowed = tools
      .slice(1)
      .map(({ sourceKind, sourceRef, name }) => ({ sourceKind, sourceRef, name }));
    const first = await methods.list('tenant-a', 'user-a', { limit: 1 }, allowed);
    assert.equal(first.entries.length, 1);
    assert.ok(first.next);
    const second = await methods.list(
      'tenant-a',
      'user-a',
      { limit: 1, after: first.next },
      allowed,
    );
    assert.equal(second.entries.length, 1);
    assert.equal(second.next, null);
    assert.deepEqual(
      new Set([...first.entries, ...second.entries].map((item) => item.descriptor.name)),
      new Set(['b', 'c']),
    );
  }));

test('concurrent updates on one version produce one winner', () =>
  owner(async () => {
    const methods = store();
    assert.ok((await methods.publish('tenant-a', 'user-a', descriptor, null)).ok);
    const results = await Promise.all([
      methods.publish('tenant-a', 'user-a', { ...descriptor, revision: 'v2-a' }, 1),
      methods.publish('tenant-a', 'user-a', { ...descriptor, revision: 'v2-b' }, 1),
    ]);
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.equal(
      results.filter(
        (result) => !result.ok && result.error.code === 'CAPABILITY_CATALOG_VERSION_CONFLICT',
      ).length,
      1,
    );
    assert.equal((await methods.read('tenant-a', 'user-a', descriptor))?.version, 2);
  }));
