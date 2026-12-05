import { createHash } from 'node:crypto';
import {
  capabilityExecutionDescriptorSchema,
  capabilityRegistryEntrySchema,
  capabilityRegistryKeySchema,
  capabilityRegistryListSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityRegistryEntry,
  CapabilityRegistryKey,
  CapabilityRegistryList,
  CapabilityRegistryPage,
} from 'librechat-data-provider';
import type { Collection } from 'mongodb';
import { getTenantId, getUserId, SYSTEM_TENANT_ID } from '../config/tenantContext';

interface Registration {
  _id: string;
  tenantId: string;
  version: number;
  enabled: boolean;
  descriptor: CapabilityExecutionDescriptor;
  dispatchFence?: number;
  policyFence?: number;
  policyChange?: CapabilityRegistryEntry['policyChange'];
}
export type CapabilityRegistryWriteResult =
  | { ok: true; value: CapabilityRegistryEntry }
  | { ok: false; error: { code: 'CAPABILITY_REGISTRY_VERSION_CONFLICT' } };

/** Management uses the same canonical registrations; no separate catalog or identity authority. */
export interface CapabilityRegistryMethods {
  readRegistryEntry(
    tenantId: string,
    input: CapabilityRegistryKey,
  ): Promise<CapabilityRegistryEntry | null>;
  listRegistryEntries(
    tenantId: string,
    input: CapabilityRegistryList,
  ): Promise<CapabilityRegistryPage>;
  setRegistryEntryEnabled(
    tenantId: string,
    input: CapabilityRegistryKey & {
      expectedVersion: number;
      enabled: boolean;
      actorUserId: string;
      requestId: string;
      expectedDescriptor: CapabilityExecutionDescriptor;
    },
  ): Promise<CapabilityRegistryWriteResult>;
}

export interface CapabilityRegistrationMethods extends CapabilityRegistryMethods {
  initializeIndexes(): Promise<void>;
  publishRegistration(input: {
    tenantId: string;
    descriptor: CapabilityExecutionDescriptor;
    enabled: boolean;
    expectedVersion: number | null;
  }): Promise<boolean>;
  getRegistration(
    tenantId: string,
    capabilityId: string,
    operation: string,
  ): Promise<{ descriptor: CapabilityExecutionDescriptor; version: number; enabled: true } | null>;
  listRegistrations(
    tenantId: string,
    toolNames: readonly string[],
  ): Promise<CapabilityExecutionDescriptor[]>;
}

const key = (values: readonly string[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
const registrationKey = (tenantId: string, capabilityId: string, operation: string) =>
  key([tenantId, capabilityId, operation]);
const validId = (value: string) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/\p{Cc}/u.test(value);
function fail(): never {
  throw new Error('CAPABILITY_EXECUTION_RECORD_INVALID');
}
function tenant(tenantId: string): void {
  if (!validId(tenantId) || tenantId === SYSTEM_TENANT_ID || getTenantId() !== tenantId)
    throw new Error('CAPABILITY_EXECUTION_SCOPE_INVALID');
}
/** Same registration authority; callers must enforce management and dispatch authorization. */
export function createCapabilityRegistryMethods(
  mongoose: typeof import('mongoose'),
): CapabilityRegistrationMethods {
  const database = () => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_EXECUTION_DATABASE_UNAVAILABLE');
    return mongoose.connection.db;
  };
  const registrations = (): Collection<Registration> =>
    database().collection('capability_registrations');
  function registryEntry(row: Registration, tenantId: string): CapabilityRegistryEntry {
    const entry = capabilityRegistryEntrySchema.parse({
      descriptor: row.descriptor,
      version: row.version,
      enabled: row.enabled,
      ...(row.policyChange === undefined ? {} : { policyChange: row.policyChange }),
    });
    if (
      row.tenantId !== tenantId ||
      row._id !==
        registrationKey(tenantId, entry.descriptor.capabilityId, entry.descriptor.operation)
    )
      fail();
    return entry;
  }
  async function getRegistration(
    tenantId: string,
    capabilityId: string,
    operation: string,
  ): Promise<{ descriptor: CapabilityExecutionDescriptor; version: number; enabled: true } | null> {
    tenant(tenantId);
    const row = await registrations().findOne({
      _id: registrationKey(tenantId, capabilityId, operation),
      tenantId,
      enabled: true,
    });
    if (!row) return null;
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    if (
      descriptor.capabilityId !== capabilityId ||
      descriptor.operation !== operation ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1
    )
      fail();
    return { descriptor, version: row.version, enabled: true };
  }
  return {
    async readRegistryEntry(tenantId, input) {
      tenant(tenantId);
      const identity = capabilityRegistryKeySchema.parse(input);
      const row = await registrations().findOne(
        {
          tenantId,
          _id: registrationKey(tenantId, identity.capabilityId, identity.operation),
        },
        { readPreference: 'primary' },
      );
      return row ? registryEntry(row, tenantId) : null;
    },
    async listRegistryEntries(tenantId, input) {
      tenant(tenantId);
      const query = capabilityRegistryListSchema.parse(input);
      const rows = await registrations()
        .find(
          {
            tenantId,
            ...(query.after === undefined ? {} : { _id: { $gt: query.after } }),
            ...(query.sourceRef === undefined ? {} : { 'descriptor.sourceRef': query.sourceRef }),
            ...(query.enabled === undefined ? {} : { enabled: query.enabled }),
          },
          { readPreference: 'primary' },
        )
        .sort({ _id: 1 })
        .limit(query.limit + 1)
        .toArray();
      const visible = rows.slice(0, query.limit);
      return {
        entries: visible.map((row) => registryEntry(row, tenantId)),
        next: rows.length > query.limit ? visible[visible.length - 1]._id : null,
      };
    },
    async setRegistryEntryEnabled(tenantId, input) {
      tenant(tenantId);
      const { capabilityId, operation } = capabilityRegistryKeySchema.parse({
        capabilityId: input.capabilityId,
        operation: input.operation,
      });
      const descriptor = capabilityExecutionDescriptorSchema.parse(input.expectedDescriptor);
      if (
        descriptor.capabilityId !== capabilityId ||
        descriptor.operation !== operation ||
        typeof input.enabled !== 'boolean' ||
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1 ||
        input.expectedVersion >= Number.MAX_SAFE_INTEGER ||
        !validId(input.actorUserId) ||
        getUserId() !== input.actorUserId ||
        !validId(input.requestId)
      )
        fail();
      const row = await registrations().findOneAndUpdate(
        {
          tenantId,
          _id: registrationKey(tenantId, capabilityId, operation),
          version: input.expectedVersion,
          descriptor,
          enabled: { $type: 'bool' },
        },
        {
          $set: {
            enabled: input.enabled,
            policyChange: {
              actorUserId: input.actorUserId,
              requestId: input.requestId,
              changedAt: new Date().toISOString(),
            },
          },
          $inc: { version: 1, policyFence: 1 },
        },
        {
          returnDocument: 'after',
          writeConcern: { w: 'majority' },
        },
      );
      return row
        ? { ok: true, value: registryEntry(row, tenantId) }
        : { ok: false, error: { code: 'CAPABILITY_REGISTRY_VERSION_CONFLICT' } };
    },
    async initializeIndexes(): Promise<void> {
      await registrations().createIndex({ tenantId: 1, _id: 1 });
      await registrations().createIndex({ tenantId: 1, 'descriptor.sourceRef': 1, _id: 1 });
      await registrations().createIndex(
        { tenantId: 1, 'descriptor.toolName': 1, 'descriptor.operation': 1 },
        { unique: true },
      );
    },
    /** Explicit deployment/admin CAS; never invoked as a fallback for an unknown tool. */
    async publishRegistration(input: {
      tenantId: string;
      descriptor: CapabilityExecutionDescriptor;
      enabled: boolean;
      expectedVersion: number | null;
    }): Promise<boolean> {
      tenant(input.tenantId);
      const descriptor = capabilityExecutionDescriptorSchema.parse(input.descriptor);
      if (
        typeof input.enabled !== 'boolean' ||
        Buffer.byteLength(JSON.stringify(descriptor), 'utf8') > 65_536 ||
        (input.expectedVersion !== null &&
          (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1))
      )
        fail();
      const identity = {
        _id: registrationKey(input.tenantId, descriptor.capabilityId, descriptor.operation),
        tenantId: input.tenantId,
      };
      if (input.expectedVersion === null) {
        try {
          await registrations().insertOne(
            { ...identity, version: 1, enabled: input.enabled, descriptor },
            { writeConcern: { w: 'majority' } },
          );
          return true;
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
            return false;
          throw error;
        }
      }
      const result = await registrations().updateOne(
        { ...identity, version: input.expectedVersion },
        {
          $set: { enabled: input.enabled, descriptor },
          $inc: { version: 1, policyFence: 1 },
        },
        { writeConcern: { w: 'majority' } },
      );
      return result.modifiedCount === 1;
    },
    getRegistration,
    async listRegistrations(tenantId, toolNames) {
      tenant(tenantId);
      if (toolNames.length > 1_000 || !toolNames.every(validId)) fail();
      const rows = await registrations()
        .find({ tenantId, enabled: true, 'descriptor.toolName': { $in: [...new Set(toolNames)] } })
        .toArray();
      return rows.map((row) => capabilityExecutionDescriptorSchema.parse(row.descriptor));
    },
  };
}
