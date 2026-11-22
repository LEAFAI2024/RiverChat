import type { MessageDeleteDependencies, MessageDeleteFilter } from './delete';
import { revokeDailyLogsThenDeleteMessage } from './delete';

function createDependencies() {
  const calls: string[] = [];
  const getMessages = jest.fn(async () => {
    calls.push('read');
    return [{ messageId: 'message-1' }];
  });
  const revokeDailyLogsForConversations = jest.fn<
    ReturnType<MessageDeleteDependencies['revokeDailyLogsForConversations']>,
    Parameters<MessageDeleteDependencies['revokeDailyLogsForConversations']>
  >(async () => {
    calls.push('revoke');
    return { ok: true as const };
  });
  const deleteMessages = jest.fn(async () => {
    calls.push('delete');
    return { acknowledged: true, deletedCount: 1 };
  });

  return {
    calls,
    dependencies: {
      getMessages,
      revokeDailyLogsForConversations,
      deleteMessages,
    } satisfies MessageDeleteDependencies,
  };
}

const filter: MessageDeleteFilter = {
  user: 'owner-1',
  conversationId: 'conversation-1',
  messageId: 'message-1',
};

test('revokes the owner and tenant Daily Logs before deleting the source message', async () => {
  const { calls, dependencies } = createDependencies();

  await expect(
    revokeDailyLogsThenDeleteMessage({ ...filter, tenantId: 'tenant-1' }, dependencies),
  ).resolves.toEqual({ ok: true, deleted: true });

  expect(calls).toEqual(['read', 'revoke', 'delete']);
  expect(dependencies.getMessages).toHaveBeenCalledWith(filter, 'messageId');
  expect(dependencies.revokeDailyLogsForConversations).toHaveBeenCalledWith('owner-1', [
    { conversationId: 'conversation-1', tenantId: 'tenant-1' },
  ]);
  expect(dependencies.deleteMessages).toHaveBeenCalledWith(filter);
});

test('does not revoke a conversation when the target message is already absent', async () => {
  const { calls, dependencies } = createDependencies();
  dependencies.getMessages.mockImplementationOnce(async () => {
    calls.push('read');
    return [];
  });

  await expect(revokeDailyLogsThenDeleteMessage(filter, dependencies)).resolves.toEqual({
    ok: true,
    deleted: false,
  });

  expect(calls).toEqual(['read']);
  expect(dependencies.revokeDailyLogsForConversations).not.toHaveBeenCalled();
  expect(dependencies.deleteMessages).not.toHaveBeenCalled();
});

test('keeps the source message when Daily Log revocation reports a purge failure', async () => {
  const { calls, dependencies } = createDependencies();
  dependencies.revokeDailyLogsForConversations.mockImplementationOnce(async () => {
    calls.push('revoke');
    return { ok: false };
  });

  await expect(revokeDailyLogsThenDeleteMessage(filter, dependencies)).resolves.toEqual({
    ok: false,
    code: 'DAILY_LOG_REVOCATION_PURGE_FAILED',
  });

  expect(calls).toEqual(['read', 'revoke']);
  expect(dependencies.deleteMessages).not.toHaveBeenCalled();
});

test('propagates source-read and marker-write failures without deleting the source', async () => {
  const readFailure = createDependencies();
  readFailure.dependencies.getMessages.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(revokeDailyLogsThenDeleteMessage(filter, readFailure.dependencies)).rejects.toThrow(
    'database unavailable',
  );
  expect(readFailure.dependencies.revokeDailyLogsForConversations).not.toHaveBeenCalled();
  expect(readFailure.dependencies.deleteMessages).not.toHaveBeenCalled();

  const markerFailure = createDependencies();
  markerFailure.dependencies.revokeDailyLogsForConversations.mockImplementationOnce(async () => {
    markerFailure.calls.push('revoke');
    throw new Error('database unavailable');
  });
  await expect(
    revokeDailyLogsThenDeleteMessage(filter, markerFailure.dependencies),
  ).rejects.toThrow('database unavailable');
  expect(markerFailure.calls).toEqual(['read', 'revoke']);
  expect(markerFailure.dependencies.deleteMessages).not.toHaveBeenCalled();
});
