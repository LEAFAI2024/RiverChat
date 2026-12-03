import { createHash } from 'node:crypto';
import {
  capabilityCatalogDescriptorSchema,
  capabilityCatalogKeySchema,
  capabilityCatalogQuerySchema,
  capabilityModuleIdSchema,
  capabilityModuleSchema,
} from 'librechat-data-provider';
import type {
  CapabilityCatalogDescriptor,
  CapabilityCatalogEntry,
  CapabilityCatalogKey,
  CapabilityCatalogPage,
  CapabilityCatalogQuery,
  CapabilityModule,
  CapabilityModuleEntry,
} from 'librechat-data-provider';
import type { Collection } from 'mongodb';
import { getTenantId, getUserId, tenantStorage, SYSTEM_TENANT_ID } from '../config/tenantContext';

interface RecordRow {
  _id: string;
  tenantId?: string;
  descriptor: CapabilityCatalogDescriptor;
  version: number;
  moduleKey: string;
}
interface ModuleRow {
  _id: string;
  tenantId?: string;
  module: CapabilityModule;
  version: number;
}
export interface CapabilityCatalogMethods {
  initializeIndexes(): Promise<void>;
  publishModule(
    tenantId: string | undefined,
    actorUserId: string,
    module: CapabilityModule,
    expectedVersion: number | null,
  ): Promise<CapabilityModuleWriteResult>;
  readModule(
    tenantId: string | undefined,
    actorUserId: string,
    moduleId: string,
  ): Promise<CapabilityModuleEntry | null>;
  listModules(tenantId: string | undefined, actorUserId: string): Promise<CapabilityModuleEntry[]>;
  publish(
    tenantId: string | undefined,
    actorUserId: string,
    descriptor: CapabilityCatalogDescriptor,
    expectedVersion: number | null,
  ): Promise<CapabilityCatalogWriteResult>;
  read(
    tenantId: string | undefined,
    actorUserId: string,
    key: CapabilityCatalogKey,
  ): Promise<CapabilityCatalogEntry | null>;
  readMany(
    tenantId: string | undefined,
    actorUserId: string,
    keys: readonly CapabilityCatalogKey[],
  ): Promise<CapabilityCatalogEntry[]>;
  listManagedKeys(
    tenantId: string | undefined,
    actorUserId: string,
  ): Promise<CapabilityCatalogKey[]>;
  list(
    tenantId: string | undefined,
    actorUserId: string,
    query: CapabilityCatalogQuery,
    allowed: readonly CapabilityCatalogKey[],
  ): Promise<CapabilityCatalogPage>;
}
export type CapabilityCatalogWriteResult =
  | { ok: true; value: CapabilityCatalogEntry }
  | {
      ok: false;
      error: {
        code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' | 'CAPABILITY_CATALOG_MODULE_NOT_FOUND';
      };
    };
export type CapabilityModuleWriteResult =
  | { ok: true; value: CapabilityModuleEntry }
  | { ok: false; error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } };
export type { CapabilityCatalogKey } from 'librechat-data-provider';
const key = (tenantId: string | undefined, sourceRef: string, name: string) =>
  createHash('sha256')
    .update(
      JSON.stringify([tenantId === undefined ? { kind: 'absent' } : tenantId, sourceRef, name]),
    )
    .digest('hex');
const moduleKey = (tenantId: string | undefined, moduleId: string) =>
  createHash('sha256')
    .update(
      JSON.stringify(['module', tenantId === undefined ? { kind: 'absent' } : tenantId, moduleId]),
    )
    .digest('hex');
const tenantFilter = (tenantId: string | undefined) =>
  tenantId === undefined ? { tenantId: { $exists: false } } : { tenantId };
function tenant(tenantId: string | undefined, actorUserId: string): void {
  if (
    !tenantStorage.getStore() ||
    tenantId === SYSTEM_TENANT_ID ||
    (tenantId !== undefined &&
      (typeof tenantId !== 'string' || !tenantId.trim() || tenantId.trim() !== tenantId)) ||
    getTenantId() !== tenantId ||
    !actorUserId ||
    getUserId() !== actorUserId
  )
    throw new Error('CAPABILITY_CATALOG_SCOPE_INVALID');
}
function entry(row: RecordRow, tenantId: string | undefined): CapabilityCatalogEntry {
  const descriptor = capabilityCatalogDescriptorSchema.parse(row.descriptor);
  if (
    row.tenantId !== tenantId ||
    row._id !== key(tenantId, descriptor.sourceRef, descriptor.name) ||
    row.moduleKey !== moduleKey(tenantId, descriptor.moduleId) ||
    !Number.isSafeInteger(row.version) ||
    row.version < 1
  )
    throw new Error('CAPABILITY_CATALOG_RECORD_INVALID');
  return { descriptor, version: row.version };
}
function moduleEntry(row: ModuleRow, tenantId: string | undefined): CapabilityModuleEntry {
  const module = capabilityModuleSchema.parse(row.module);
  if (
    row.tenantId !== tenantId ||
    row._id !== moduleKey(tenantId, module.moduleId) ||
    !Number.isSafeInteger(row.version) ||
    row.version < 1
  )
    throw new Error('CAPABILITY_CATALOG_RECORD_INVALID');
  return { module, version: row.version };
}
function selection(
  tenantId: string | undefined,
  input: CapabilityCatalogKey,
): { _id: string; 'descriptor.sourceKind': 'mcp' | 'api' } {
  const parsed = capabilityCatalogKeySchema.parse({
    sourceKind: input.sourceKind,
    sourceRef: input.sourceRef,
    name: input.name,
  });
  return {
    _id: key(tenantId, parsed.sourceRef, parsed.name),
    'descriptor.sourceKind': parsed.sourceKind,
  };
}
export function createCapabilityCatalogMethods(
  mongoose: typeof import('mongoose'),
): CapabilityCatalogMethods {
  const records = (): Collection<RecordRow> => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_CATALOG_DATABASE_UNAVAILABLE');
    return mongoose.connection.db.collection('capability_catalog');
  };
  const modules = (): Collection<ModuleRow> => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_CATALOG_DATABASE_UNAVAILABLE');
    return mongoose.connection.db.collection('capability_modules');
  };
  async function activeRows(
    filter: Record<string, unknown>,
    limit: number,
    tenantId: string | undefined,
  ): Promise<RecordRow[]> {
    const rows = await records()
      .aggregate<RecordRow & { parent: ModuleRow[] }>(
        [
          { $match: filter },
          {
            $lookup: {
              from: 'capability_modules',
              localField: 'moduleKey',
              foreignField: '_id',
              as: 'parent',
            },
          },
          { $match: { 'parent.module.enabled': true } },
          { $sort: { _id: 1 } },
          { $limit: limit },
        ],
        { readPreference: 'primary' },
      )
      .toArray();
    for (const row of rows) {
      const current = entry(row, tenantId);
      if (
        row.parent.length !== 1 ||
        moduleEntry(row.parent[0], tenantId).module.moduleId !== current.descriptor.moduleId
      )
        throw new Error('CAPABILITY_CATALOG_RECORD_INVALID');
    }
    return rows;
  }
  return {
    async initializeIndexes() {
      await modules().createIndex({ tenantId: 1, 'module.moduleId': 1 }, { unique: true });
      await records().createIndex(
        { tenantId: 1, 'descriptor.sourceRef': 1, 'descriptor.name': 1 },
        { unique: true },
      );
      await records().createIndex({
        tenantId: 1,
        'descriptor.enabled': 1,
        'descriptor.category': 1,
        _id: 1,
      });
    },
    async publishModule(tenantId, actorUserId, input, expectedVersion) {
      tenant(tenantId, actorUserId);
      const module = capabilityModuleSchema.parse(input);
      if (
        expectedVersion !== null &&
        (!Number.isSafeInteger(expectedVersion) ||
          expectedVersion < 1 ||
          expectedVersion >= Number.MAX_SAFE_INTEGER)
      )
        throw new Error('CAPABILITY_CATALOG_INPUT_INVALID');
      const identity = { _id: moduleKey(tenantId, module.moduleId), ...tenantFilter(tenantId) };
      if (expectedVersion === null) {
        try {
          const row = {
            _id: identity._id,
            ...(tenantId === undefined ? {} : { tenantId }),
            module,
            version: 1,
          };
          await modules().insertOne(row, { writeConcern: { w: 'majority' } });
          tenant(tenantId, actorUserId);
          return { ok: true, value: moduleEntry(row, tenantId) };
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
            return { ok: false, error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } };
          throw error;
        }
      }
      const row = await modules().findOneAndUpdate(
        { ...identity, version: expectedVersion },
        { $set: { module }, $inc: { version: 1 } },
        { returnDocument: 'after', writeConcern: { w: 'majority' } },
      );
      tenant(tenantId, actorUserId);
      return row
        ? { ok: true, value: moduleEntry(row, tenantId) }
        : { ok: false, error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } };
    },
    async readModule(tenantId, actorUserId, input) {
      tenant(tenantId, actorUserId);
      const moduleId = capabilityModuleIdSchema.parse(input);
      const row = await modules().findOne(
        { _id: moduleKey(tenantId, moduleId), ...tenantFilter(tenantId) },
        { readPreference: 'primary' },
      );
      tenant(tenantId, actorUserId);
      return row ? moduleEntry(row, tenantId) : null;
    },
    async listModules(tenantId, actorUserId) {
      tenant(tenantId, actorUserId);
      const rows = await modules()
        .find(tenantFilter(tenantId), { readPreference: 'primary' })
        .sort({ _id: 1 })
        .limit(1001)
        .toArray();
      tenant(tenantId, actorUserId);
      if (rows.length > 1000) throw new Error('CAPABILITY_CATALOG_CAPACITY_EXCEEDED');
      return rows.map((row) => moduleEntry(row, tenantId));
    },
    async publish(tenantId, actorUserId, input, expectedVersion) {
      tenant(tenantId, actorUserId);
      const descriptor = capabilityCatalogDescriptorSchema.parse(input);
      const parent = await modules().findOne({
        _id: moduleKey(tenantId, descriptor.moduleId),
        ...tenantFilter(tenantId),
      });
      tenant(tenantId, actorUserId);
      if (!parent) return { ok: false, error: { code: 'CAPABILITY_CATALOG_MODULE_NOT_FOUND' } };
      moduleEntry(parent, tenantId);
      if (
        Buffer.byteLength(JSON.stringify(descriptor), 'utf8') > 65_536 ||
        (expectedVersion !== null &&
          (!Number.isSafeInteger(expectedVersion) ||
            expectedVersion < 1 ||
            expectedVersion >= Number.MAX_SAFE_INTEGER))
      )
        throw new Error('CAPABILITY_CATALOG_INPUT_INVALID');
      const identity = {
        _id: key(tenantId, descriptor.sourceRef, descriptor.name),
        ...tenantFilter(tenantId),
      };
      if (expectedVersion === null) {
        try {
          const row = {
            _id: identity._id,
            ...(tenantId === undefined ? {} : { tenantId }),
            descriptor,
            moduleKey: moduleKey(tenantId, descriptor.moduleId),
            version: 1,
          };
          await records().insertOne(row, { writeConcern: { w: 'majority' } });
          tenant(tenantId, actorUserId);
          return { ok: true, value: entry(row, tenantId) };
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
            return { ok: false, error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } };
          throw error;
        }
      }
      const row = await records().findOneAndUpdate(
        {
          ...identity,
          version: expectedVersion,
          'descriptor.sourceKind': descriptor.sourceKind,
          'descriptor.moduleId': descriptor.moduleId,
        },
        {
          $set: { descriptor, moduleKey: moduleKey(tenantId, descriptor.moduleId) },
          $inc: { version: 1 },
        },
        { returnDocument: 'after', writeConcern: { w: 'majority' } },
      );
      tenant(tenantId, actorUserId);
      return row
        ? { ok: true, value: entry(row, tenantId) }
        : { ok: false, error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' } };
    },
    async read(tenantId, actorUserId, input) {
      tenant(tenantId, actorUserId);
      const { sourceKind, sourceRef, name } = capabilityCatalogKeySchema.parse({
        sourceKind: input.sourceKind,
        sourceRef: input.sourceRef,
        name: input.name,
      });
      const row = await records().findOne(
        {
          _id: key(tenantId, sourceRef, name),
          ...tenantFilter(tenantId),
          'descriptor.sourceKind': sourceKind,
        },
        { readPreference: 'primary' },
      );
      tenant(tenantId, actorUserId);
      return row ? entry(row, tenantId) : null;
    },
    async listManagedKeys(tenantId, actorUserId) {
      tenant(tenantId, actorUserId);
      const rows = await activeRows(
        { ...tenantFilter(tenantId), 'descriptor.enabled': true },
        1001,
        tenantId,
      );
      tenant(tenantId, actorUserId);
      if (rows.length > 1000) throw new Error('CAPABILITY_CATALOG_CAPACITY_EXCEEDED');
      return rows.map((row) => {
        const { sourceKind, sourceRef, name } = entry(row, tenantId).descriptor;
        return { sourceKind, sourceRef, name };
      });
    },
    async readMany(tenantId, actorUserId, keys) {
      tenant(tenantId, actorUserId);
      if (!Array.isArray(keys) || keys.length > 100)
        throw new Error('CAPABILITY_CATALOG_INPUT_INVALID');
      if (!keys.length) return [];
      const selected = keys.map((item) => selection(tenantId, item));
      const rows = await activeRows(
        { ...tenantFilter(tenantId), 'descriptor.enabled': true, $or: selected },
        100,
        tenantId,
      );
      tenant(tenantId, actorUserId);
      return rows.map((row) => entry(row, tenantId));
    },
    async list(tenantId, actorUserId, input, allowed) {
      tenant(tenantId, actorUserId);
      const query = capabilityCatalogQuerySchema.parse(input);
      if (!Array.isArray(allowed) || allowed.length > 1_000)
        throw new Error('CAPABILITY_CATALOG_INPUT_INVALID');
      const selected = allowed.map((item) => selection(tenantId, item));
      if (!selected.length) return { entries: [], next: null };
      const keyword = query.keyword?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rows = await activeRows(
        {
          ...tenantFilter(tenantId),
          'descriptor.enabled': true,
          $and: [
            { $or: selected },
            ...(keyword
              ? [
                  {
                    $or: [
                      { 'descriptor.name': { $regex: keyword, $options: 'i' } },
                      { 'descriptor.description': { $regex: keyword, $options: 'i' } },
                      { 'descriptor.keywords': { $regex: keyword, $options: 'i' } },
                    ],
                  },
                ]
              : []),
          ],
          ...(query.after ? { _id: { $gt: query.after } } : {}),
          ...(query.moduleId ? { 'descriptor.moduleId': query.moduleId } : {}),
          ...(query.category ? { 'descriptor.category': query.category } : {}),
        },
        query.limit + 1,
        tenantId,
      );
      tenant(tenantId, actorUserId);
      const page = rows.slice(0, query.limit);
      return {
        entries: page.map((row) => entry(row, tenantId)),
        next: rows.length > query.limit ? page[page.length - 1]._id : null,
      };
    },
  };
}
