import { createHash } from 'node:crypto';
import { QueryClient } from '@tanstack/react-query';
import type { InfiniteData } from '@tanstack/react-query';
import type { NotebookItem, NotebookPage } from '../notebook';
import { revokeDailyLogCache } from './react-query-service';
import { NOTEBOOK_DAILY_SELECTION } from '../notebook';
import { QueryKeys } from '../keys';

const dailyLog = (id: string, conversationId: string): NotebookItem => {
  const content = `Summary for ${id}`;
  const contentSha256 = createHash('sha256').update(content).digest('hex');
  const provenance = {
    version: 1 as const,
    producer: 'notebook:daily' as const,
    day: '2026-11-12',
    timezone: 'UTC',
    capturedAt: '2026-11-12T23:59:00Z',
    contentSha256,
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message' as const,
        conversationId,
        messageId: `message-${id}`,
        role: 'assistant' as const,
        createdAt: '2026-11-12T12:00:00Z',
        updatedAt: '2026-11-12T12:00:00Z',
        sha256: 'b'.repeat(64),
      },
    ],
  };

  return {
    id,
    revision: 0,
    kind: 'daily_log',
    title: 'Daily log',
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    createdAt: '2026-11-12T23:59:00Z',
    updatedAt: '2026-11-12T23:59:00Z',
  };
};

it('revokes logs sourced from any cascaded conversation for only the selected owner', async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ownerKey = [QueryKeys.notebook, 'owner-1', 'daily_log', '', undefined];
  const otherOwnerKey = [QueryKeys.notebook, 'owner-2', 'daily_log', '', undefined];
  const ownerPage: InfiniteData<NotebookPage> = {
    pages: [
      {
        items: [
          dailyLog('root-log', 'root-conversation'),
          dailyLog('child-log', 'child-conversation'),
          dailyLog('retained-log', 'unrelated-conversation'),
        ],
      },
    ],
    pageParams: [undefined],
  };
  const otherOwnerPage: InfiniteData<NotebookPage> = {
    pages: [{ items: [dailyLog('other-owner-log', 'root-conversation')] }],
    pageParams: [undefined],
  };
  queryClient.setQueryData(ownerKey, ownerPage);
  queryClient.setQueryData(otherOwnerKey, otherOwnerPage);

  await revokeDailyLogCache(queryClient, 'owner-1', ['root-conversation', 'child-conversation']);

  expect(queryClient.getQueryData<InfiniteData<NotebookPage>>(ownerKey)?.pages[0]?.items).toEqual([
    ownerPage.pages[0]?.items[2],
  ]);
  expect(queryClient.getQueryData<InfiniteData<NotebookPage>>(otherOwnerKey)).toEqual(
    otherOwnerPage,
  );
  queryClient.clear();
});
