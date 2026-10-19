import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { WhatsAppUploads } from './uploads';

type UploadState = 'receiving' | 'ready' | 'bound' | 'deleting' | 'deleted';

interface LedgerOptions {
  initialStates: Record<string, UploadState>;
  candidateIds?: string[];
  manualSendLedger?: boolean;
  failMarkOnce?: boolean;
  failDeleteOnce?: boolean;
  failCommitNumber?: number;
  root: string;
}

function makeLedger({
  initialStates,
  candidateIds = [],
  manualSendLedger = true,
  failMarkOnce = false,
  failDeleteOnce = false,
  failCommitNumber,
  root,
}: LedgerOptions) {
  const states = new Map(Object.entries(initialStates));
  const fileExistsAtPendingRead: boolean[] = [];
  const fileExistsAtDelete: boolean[] = [];
  const fileExistsAtCommit = new Map<string, boolean[]>();
  let commitNumber = 0;
  let shouldFailMark = failMarkOnce;
  let shouldFailDelete = failDeleteOnce;
  let transactionSnapshot: Map<string, UploadState> | undefined;
  const query = jest.fn(async (sql: string, parameters: unknown[] = []) => {
    if (sql === 'BEGIN') {
      transactionSnapshot = new Map(states);
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'COMMIT') {
      commitNumber += 1;
      for (const id of Object.keys(initialStates)) {
        const observations = fileExistsAtCommit.get(id) ?? [];
        observations.push(existsSync(join(root, id, 'payload')));
        fileExistsAtCommit.set(id, observations);
      }
      if (commitNumber === failCommitNumber) throw new Error('UPLOAD_COMMIT_FAILURE');
      transactionSnapshot = undefined;
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'ROLLBACK') {
      if (transactionSnapshot) {
        states.clear();
        for (const [id, state] of transactionSnapshot) states.set(id, state);
      }
      transactionSnapshot = undefined;
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('to_regclass'))
      return { rows: [{ available: manualSendLedger }], rowCount: 1 };
    if (sql.startsWith('SELECT u.upload_id')) {
      const ids = [
        ...candidateIds,
        ...[...states].filter(([, state]) => state === 'deleting').map(([id]) => id),
      ];
      const rows = [...new Set(ids)]
        .filter((id) => states.get(id) !== undefined && states.get(id) !== 'deleted')
        .map((upload_id) => ({ upload_id }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT * FROM leaf_whatsapp.uploads')) {
      const id = String(parameters[3]);
      const state = states.get(id);
      const rows = state && state !== 'deleted' ? [{ state }] : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT upload_id FROM leaf_whatsapp.uploads')) {
      const id = String(parameters[3]);
      const state = states.get(id);
      fileExistsAtPendingRead.push(existsSync(join(root, id, 'payload')));
      const rows = state === 'deleting' ? [{ upload_id: id }] : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith("UPDATE leaf_whatsapp.uploads SET state='deleting'")) {
      if (shouldFailMark) {
        shouldFailMark = false;
        throw new Error('UPLOAD_MARK_FAILURE');
      }
      if (sql.includes('expires_at=clock_timestamp()')) {
        const id = String(parameters[3]);
        if (states.has(id) && states.get(id) !== 'deleted') states.set(id, 'deleting');
        const rows = states.get(id) === 'deleting' ? [{ upload_id: id }] : [];
        return { rows, rowCount: rows.length };
      }
      const ids = parameters[5] as string[];
      for (const id of ids) {
        if (states.has(id) && states.get(id) !== 'deleted') states.set(id, 'deleting');
      }
      return { rows: [], rowCount: ids.length };
    }
    if (sql.startsWith('DELETE FROM leaf_whatsapp.uploads')) {
      const id = String(parameters[3]);
      fileExistsAtDelete.push(existsSync(join(root, id, 'payload')));
      if (shouldFailDelete) {
        shouldFailDelete = false;
        throw new Error('UPLOAD_DELETE_FAILURE');
      }
      if (states.get(id) === 'deleting') {
        states.set(id, 'deleted');
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  const client = { query, release: jest.fn() } as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, query, states, fileExistsAtPendingRead, fileExistsAtDelete, fileExistsAtCommit };
}

async function fixture(
  initialStates: Record<string, UploadState>,
  options: Omit<LedgerOptions, 'initialStates' | 'root'> = {},
) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'leaf-whatsapp-upload-cleanup-'));
  for (const id of Object.keys(initialStates)) {
    await mkdir(join(root, id));
    await writeFile(join(root, id, 'payload'), 'test upload');
  }
  const ledger = makeLedger({ ...options, initialStates, root });
  const binding: WhatsAppBinding = {
    tenantId: 'tenant',
    riverUserId: 'owner',
    accountId: 'account',
    label: 'Test line',
    storePath: join(root, 'source'),
    timeZone: 'UTC',
  };
  return {
    ...ledger,
    root,
    binding,
    uploads: new WhatsAppUploads(ledger.pool, root, async () => undefined),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

describe('WhatsApp expired upload cleanup', () => {
  test('commits a deleting marker before removing expired terminal uploads', async () => {
    const expiredId = randomUUID();
    const sentId = randomUUID();
    const dispatchingId = randomUUID();
    const stillLiveId = randomUUID();
    const state = await fixture(
      {
        [expiredId]: 'ready',
        [sentId]: 'bound',
        [dispatchingId]: 'bound',
        [stillLiveId]: 'ready',
      },
      { candidateIds: [expiredId, sentId] },
    );
    await mkdir(join(state.root, 'unowned'));
    await writeFile(join(state.root, 'unowned', 'payload'), 'unowned upload');

    try {
      await expect(state.uploads.cleanupExpired(state.binding, async () => {})).resolves.toBe(2);
      expect(state.states.get(expiredId)).toBe('deleted');
      expect(state.states.get(sentId)).toBe('deleted');
      expect(state.states.get(dispatchingId)).toBe('bound');
      expect(state.states.get(stillLiveId)).toBe('ready');
      expect(await readdir(state.root)).toEqual(
        expect.arrayContaining([dispatchingId, stillLiveId, 'unowned']),
      );
      expect(await readdir(state.root)).not.toContain(expiredId);
      expect(await readdir(state.root)).not.toContain(sentId);
      expect(state.fileExistsAtPendingRead).toEqual([true, false, true, false]);
      expect(state.fileExistsAtDelete).toEqual([false, false]);
      expect(state.fileExistsAtCommit.get(expiredId)).toEqual([true, true, false, false, false]);
      expect(state.fileExistsAtCommit.get(sentId)).toEqual([true, true, true, true, false]);
      const candidateQuery = state.query.mock.calls.find(([sql]) =>
        sql.startsWith('SELECT u.upload_id'),
      )?.[0];
      expect(candidateQuery).toContain("s.state IN ('sent','rejected','uncertain')");
      expect(candidateQuery).toContain('FOR UPDATE OF u SKIP LOCKED');
    } finally {
      await state.close();
    }
  });

  test('still cleans unbound uploads before the manual-send ledger has been initialized', async () => {
    const expiredId = randomUUID();
    const state = await fixture(
      { [expiredId]: 'ready' },
      { candidateIds: [expiredId], manualSendLedger: false },
    );

    try {
      await expect(state.uploads.cleanupExpired(state.binding, async () => {})).resolves.toBe(1);
      expect(state.states.get(expiredId)).toBe('deleted');
      expect(await readdir(state.root)).toEqual([]);
      expect(state.query.mock.calls.some(([sql]) => sql.startsWith('SELECT u.upload_id'))).toBe(
        true,
      );
      expect(state.fileExistsAtPendingRead).toEqual([true, false]);
      expect(state.fileExistsAtDelete).toEqual([false]);
      expect(state.fileExistsAtCommit.get(expiredId)).toEqual([true, true, false]);
    } finally {
      await state.close();
    }
  });

  test.each([
    ['rollback before marking', { failMarkOnce: true }],
    ['marker commit failure', { failCommitNumber: 1 }],
  ] as const)('%s leaves the original file intact', async (_name, failure) => {
    const expiredId = randomUUID();
    const state = await fixture(
      { [expiredId]: 'ready' },
      { ...failure, candidateIds: [expiredId] },
    );

    try {
      await expect(state.uploads.cleanupExpired(state.binding, async () => {})).rejects.toThrow();
      expect(state.states.get(expiredId)).toBe('ready');
      expect(existsSync(join(state.root, expiredId, 'payload'))).toBe(true);
      expect(state.fileExistsAtPendingRead).toEqual([]);
    } finally {
      await state.close();
    }
  });

  test.each([
    ['ledger delete failure', { failDeleteOnce: true }],
    ['final delete transaction commit failure', { failCommitNumber: 3 }],
  ] as const)(
    '%s keeps a retryable marker until ledger deletion succeeds',
    async (_name, failure) => {
      const expiredId = randomUUID();
      const state = await fixture(
        { [expiredId]: 'ready' },
        { ...failure, candidateIds: [expiredId] },
      );

      try {
        await expect(state.uploads.cleanupExpired(state.binding, async () => {})).rejects.toThrow();
        expect(state.states.get(expiredId)).toBe('deleting');
        expect(existsSync(join(state.root, expiredId, 'payload'))).toBe(false);
        expect(state.fileExistsAtPendingRead).toEqual([true, false]);
        await expect(state.uploads.cleanupExpired(state.binding, async () => {})).resolves.toBe(1);
        expect(state.states.get(expiredId)).toBe('deleted');
        expect(state.fileExistsAtPendingRead).toEqual([true, false, false, false]);
        expect(state.fileExistsAtDelete).toEqual([false, false]);
        expect(state.fileExistsAtCommit.get(expiredId)?.slice(-1)[0]).toBe(false);
        expect(await readdir(state.root)).toEqual([]);
      } finally {
        await state.close();
      }
    },
  );

  test('cancel does not unlink when its deleting marker fails to commit', async () => {
    const uploadId = randomUUID();
    const state = await fixture({ [uploadId]: 'ready' }, { failCommitNumber: 1 });

    try {
      await expect(state.uploads.cancel(state.binding, uploadId, async () => {})).rejects.toThrow(
        'UPLOAD_COMMIT_FAILURE',
      );
      expect(state.states.get(uploadId)).toBe('ready');
      expect(existsSync(join(state.root, uploadId, 'payload'))).toBe(true);
      expect(state.fileExistsAtPendingRead).toEqual([]);
    } finally {
      await state.close();
    }
  });

  test('cancel keeps a retryable marker when final ledger deletion cannot commit', async () => {
    const uploadId = randomUUID();
    const state = await fixture({ [uploadId]: 'ready' }, { failCommitNumber: 3 });

    try {
      await expect(state.uploads.cancel(state.binding, uploadId, async () => {})).rejects.toThrow(
        'UPLOAD_COMMIT_FAILURE',
      );
      expect(state.states.get(uploadId)).toBe('deleting');
      expect(existsSync(join(state.root, uploadId, 'payload'))).toBe(false);
      expect(state.fileExistsAtDelete).toEqual([false]);
      expect(state.fileExistsAtCommit.get(uploadId)).toEqual([true, true, false]);

      await expect(
        state.uploads.cancel(state.binding, uploadId, async () => {}),
      ).resolves.toBeUndefined();
      expect(state.states.get(uploadId)).toBe('deleted');
      expect(existsSync(join(state.root, uploadId, 'payload'))).toBe(false);
      expect(state.fileExistsAtCommit.get(uploadId)?.slice(-3)).toEqual([false, false, false]);
    } finally {
      await state.close();
    }
  });

  test('keeps the deleting marker after filesystem cleanup failure and retries without deleting unrelated files', async () => {
    const expiredId = randomUUID();
    const state = await fixture({ [expiredId]: 'ready' }, { candidateIds: [expiredId] });
    const obstruction = join(state.root, expiredId, 'unexpected-file');
    await writeFile(obstruction, 'preserve unrelated file');

    try {
      await expect(
        state.uploads.cleanupExpired(state.binding, async () => {}),
      ).rejects.toMatchObject({ code: 'ENOTEMPTY' });
      expect(state.states.get(expiredId)).toBe('deleting');
      expect(existsSync(join(state.root, expiredId, 'payload'))).toBe(false);
      expect(existsSync(obstruction)).toBe(true);
      expect(state.fileExistsAtDelete).toEqual([]);
      await unlink(obstruction);
      await expect(state.uploads.cleanupExpired(state.binding, async () => {})).resolves.toBe(1);
      expect(state.states.get(expiredId)).toBe('deleted');
      expect(state.fileExistsAtDelete).toEqual([false]);
      expect(await readdir(state.root)).toEqual([]);
    } finally {
      await state.close();
    }
  });
});
