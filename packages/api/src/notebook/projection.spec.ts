import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { createModels } from '@librechat/data-schemas';
import { NOTEBOOK_DAILY_SELECTION, notebookItemResponseSchema } from 'librechat-data-provider';
import { serializeNotebook } from './handlers';

const content = 'Recorded source text';
const timestamp = '2026-10-17T01:00:00.000Z';
const reference = JSON.stringify({
  version: 1,
  producer: 'notebook:daily',
  day: '2026-10-17',
  timezone: 'UTC',
  capturedAt: timestamp,
  contentSha256: createHash('sha256').update(content).digest('hex'),
  selection: NOTEBOOK_DAILY_SELECTION,
  sources: [
    {
      kind: 'message',
      conversationId: 'conversation-1',
      messageId: 'message-1',
      role: 'user',
      createdAt: timestamp,
      updatedAt: timestamp,
      sha256: 'a'.repeat(64),
    },
  ],
});

describe('serializeNotebook', () => {
  const Notebook = createModels(mongoose).Notebook;
  const row = Notebook.hydrate({
    id: 'daily:fixture',
    user: new mongoose.Types.ObjectId(),
    tenantId: 'tenant-1',
    kind: 'daily_log',
    title: 'Daily journal',
    content,
    source: { kind: 'activity', reference },
    archived: false,
    history: [{ title: 'old title', content: 'old content', revision: 0, changedAt: new Date() }],
    createdAt: new Date(timestamp),
    updatedAt: new Date(timestamp),
    __v: 2,
  });

  it('projects only the strict Notebook item contract while retaining required provenance', () => {
    const item = serializeNotebook(row);

    expect(notebookItemResponseSchema.parse(item)).toEqual(item);
    expect(Object.keys(item).sort()).toEqual([
      'archived',
      'content',
      'createdAt',
      'id',
      'kind',
      'revision',
      'source',
      'title',
      'updatedAt',
    ]);
    expect(item.source).toEqual({ kind: 'activity', reference });
    expect(item).not.toHaveProperty('user');
    expect(item).not.toHaveProperty('tenantId');
    expect(item).not.toHaveProperty('history');
  });

  it('fails serialization when a persisted item violates the strict contract', () => {
    const invalidRow = Notebook.hydrate({ ...row.toObject(), title: '' });

    expect(() => serializeNotebook(invalidRow)).toThrow();
  });
});
