import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertNoPlaintextSecrets, clone, FoundationError } from './contracts.mjs';
import { decryptToken, encryptToken } from './crypto.mjs';
import { assertSingleProcessRuntime } from './runtime.mjs';

const storeLocks = new Map();

function withKeyedMutex(key, operation) {
  const previous = storeLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  storeLocks.set(key, current);
  return previous.then(operation).finally(() => {
    release();
    if (storeLocks.get(key) === current) {
      storeLocks.delete(key);
    }
  });
}

function validateState(state) {
  if (state === null || typeof state !== 'object' || Array.isArray(state) || state.users === null || typeof state.users !== 'object' || Array.isArray(state.users) || state.contexts === null || typeof state.contexts !== 'object' || Array.isArray(state.contexts) || !Array.isArray(state.audit)) {
    throw new FoundationError('FOUNDATION_STATE_INVALID', 'foundation state shape is invalid');
  }
  if (!Number.isInteger(state.revision) || state.revision < 0) {
    throw new FoundationError('FOUNDATION_STATE_INVALID', 'foundation state revision is invalid');
  }
  assertNoPlaintextSecrets(state);
  return state;
}

export function emptyState() {
  return { revision: 0, users: {}, contexts: {}, audit: [] };
}

async function runTransaction(store, mutator) {
  return withKeyedMutex(store.lockKey, async () => {
    const state = validateState(await store.loadUnlocked());
    let result;
    let failure;
    try {
      result = await mutator(state);
    } catch (error) {
      failure = error;
    }
    state.revision += 1;
    await store.saveUnlocked(state, state.revision - 1);
    if (failure) {
      throw failure;
    }
    return result;
  });
}

export class InMemoryFoundationStore {
  constructor(initialState = emptyState()) {
    this.state = validateState(clone(initialState));
    this.lockKey = `memory:${crypto.randomUUID()}`;
  }

  async loadUnlocked() {
    return clone(this.state);
  }

  async saveUnlocked(nextState, expectedRevision) {
    const state = validateState(clone(nextState));
    if (state.revision !== expectedRevision + 1) {
      throw new FoundationError('STORE_CONFLICT', 'foundation state revision conflict');
    }
    this.state = state;
  }

  async load() {
    return withKeyedMutex(this.lockKey, () => this.loadUnlocked());
  }

  async save(nextState) {
    return withKeyedMutex(this.lockKey, async () => {
      const current = validateState(await this.loadUnlocked());
      const candidate = clone(nextState);
      const expectedRevision = Number.isInteger(candidate.revision) ? candidate.revision : 0;
      if (expectedRevision !== current.revision) {
        throw new FoundationError('STORE_CONFLICT', 'foundation state revision conflict');
      }
      candidate.revision = expectedRevision + 1;
      await this.saveUnlocked(candidate, expectedRevision);
    });
  }

  async transact(mutator) {
    return runTransaction(this, mutator);
  }
}

export class FileFoundationStore {
  constructor(dataDirectory, { key }) {
    if (typeof dataDirectory !== 'string' || dataDirectory.trim() === '') {
      throw new FoundationError('PLUGIN_DATA_UNAVAILABLE', 'PLUGIN_DATA is required');
    }
    if (!Buffer.isBuffer(key) || key.length !== 32) {
      throw new FoundationError('INVALID_LOCKER_KEY', 'foundation store key must be 32 bytes');
    }
    assertSingleProcessRuntime();
    this.filePath = path.resolve(dataDirectory, 'foundation-state.json');
    this.lockKey = `file:${this.filePath}`;
    this.key = key;
  }

  async loadUnlocked() {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const envelope = JSON.parse(raw);
      if (envelope?.format !== 'leaf-state-v1' || typeof envelope.encryptedState !== 'string') {
        throw new FoundationError('FOUNDATION_STATE_INVALID', 'foundation state envelope is invalid');
      }
      return JSON.parse(decryptToken(envelope.encryptedState, this.key));
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return emptyState();
      }
      if (error instanceof FoundationError) {
        throw error;
      }
      throw new FoundationError('FOUNDATION_STATE_UNREADABLE', 'foundation state could not be read');
    }
  }

  async saveUnlocked(nextState, expectedRevision) {
    const state = validateState(clone(nextState));
    if (state.revision !== expectedRevision + 1) {
      throw new FoundationError('STORE_CONFLICT', 'foundation state revision conflict');
    }
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const envelope = { format: 'leaf-state-v1', encryptedState: encryptToken(JSON.stringify(state), this.key) };
    const temporaryPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(envelope), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, this.filePath);
    await fs.chmod(this.filePath, 0o600);
  }

  async load() {
    return withKeyedMutex(this.lockKey, async () => validateState(await this.loadUnlocked()));
  }

  async save(nextState) {
    return withKeyedMutex(this.lockKey, async () => {
      const current = validateState(await this.loadUnlocked());
      const candidate = clone(nextState);
      const expectedRevision = Number.isInteger(candidate.revision) ? candidate.revision : 0;
      if (expectedRevision !== current.revision) {
        throw new FoundationError('STORE_CONFLICT', 'foundation state revision conflict');
      }
      candidate.revision = expectedRevision + 1;
      await this.saveUnlocked(candidate, expectedRevision);
    });
  }

  async transact(mutator) {
    return runTransaction(this, mutator);
  }
}
