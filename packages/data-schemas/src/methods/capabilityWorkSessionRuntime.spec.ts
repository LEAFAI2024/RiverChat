import type { CapabilityWorkSessionRequestAuthorities } from './capabilityWorkSessionRuntime';
import { createCapabilityWorkSessionRuntime } from './capabilityWorkSessionRuntime';

function fakeMongoose() {
  const createIndex = jest.fn(async () => 'index');
  const command = jest.fn(async () => ({ setName: 'replica0' }));
  const collection = jest.fn(() => ({ createIndex }));
  const db = {
    admin: () => ({ command }),
    collection,
  };
  const mongoose = {
    connection: { db },
  } as unknown as typeof import('mongoose');
  return { mongoose, createIndex, command, collection };
}

function authorities(): CapabilityWorkSessionRequestAuthorities {
  return {
    emailReadAclAuthority: { resolve: jest.fn() },
    executionAuthority: {
      authorizeDispatch: jest.fn(),
      resolveOutcome: jest.fn(),
      resolveRawCompletion: jest.fn(),
    },
  } as unknown as CapabilityWorkSessionRequestAuthorities;
}

const limits = {
  maxRuns: 100,
  maxOperations: 100,
  maxAttempts: 100,
  cleanupReserve: 5,
};

describe('Capability WorkSession persistent runtime', () => {
  it('initializes the canonical registry and replica-set ledger indexes once, then creates fresh request stores', async () => {
    const mongo = fakeMongoose();
    const runtime = createCapabilityWorkSessionRuntime(mongo.mongoose, limits);

    await Promise.all([runtime.initializeIndexes(), runtime.initializeIndexes()]);
    const first = await runtime.createRequestStore(authorities());
    const second = await runtime.createRequestStore(authorities());

    expect(first).not.toBe(second);
    expect(mongo.command).toHaveBeenCalledTimes(1);
    expect(mongo.collection).toHaveBeenCalledWith('capability_registrations');
    expect(mongo.collection).toHaveBeenCalledWith('capability_work_authorities');
    expect(mongo.collection).toHaveBeenCalledWith('capability_work_operations');
    expect(mongo.collection).toHaveBeenCalledWith('capability_work_attempts');
    expect(mongo.collection).toHaveBeenCalledWith('capability_work_receipts');
    expect(mongo.collection).toHaveBeenCalledWith('capability_work_raw_completions');
    expect(mongo.createIndex).toHaveBeenCalledTimes(17);
  });

  it('rejects a request store without fresh source ACL and evidence verifiers', async () => {
    const runtime = createCapabilityWorkSessionRuntime(fakeMongoose().mongoose, limits);

    await expect(
      runtime.createRequestStore({
        emailReadAclAuthority: { resolve: jest.fn() },
        executionAuthority: {
          authorizeDispatch: jest.fn(),
          resolveOutcome: jest.fn(),
        } as unknown as CapabilityWorkSessionRequestAuthorities['executionAuthority'],
      }),
    ).rejects.toThrow('CAPABILITY_WORK_AUTHORITY_UNAVAILABLE');
  });
});
