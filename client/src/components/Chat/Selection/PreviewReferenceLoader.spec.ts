import type { ToolCallPartResponse } from 'librechat-data-provider';
import type { PreviewReferencePart } from './PreviewReferenceLoader';
import { hydrateWorkReferences } from './PreviewReferenceLoader';

const parts = (count: number): PreviewReferencePart[] =>
  Array.from({ length: count }, (_, index) => ({
    conversationId: 'conversation-1',
    messageId: 'assistant-1',
    partIndex: index,
    toolCallId: `tool-${index}`,
    revision: `revision-${index}`,
  }));

function toolResult(part: PreviewReferencePart): ToolCallPartResponse {
  const id = part.partIndex + 100;
  return {
    conversationId: part.conversationId,
    messageId: part.messageId,
    partIndex: part.partIndex,
    tool_call: {
      id: part.toolCallId,
      name: 'leaf_query_local_work_sql',
      output: JSON.stringify({
        success: true,
        data: {
          scope: 'authorized_group_system_captures',
          groupId: '764',
          selectableReferences: [
            {
              kind: 'task',
              groupId: '764',
              id,
              sourceId: `system:task:${id}`,
              label: `Task ${id}`,
            },
          ],
        },
      }),
    },
  } as ToolCallPartResponse;
}

test('hydrates every work result while limiting each batch to two concurrent requests', async () => {
  let active = 0;
  let maximumActive = 0;
  const fetchPart = jest.fn(async (part: PreviewReferencePart) => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await Promise.resolve();
    active--;
    return toolResult(part);
  });

  const result = await hydrateWorkReferences(parts(5), fetchPart, () => true);

  expect(fetchPart).toHaveBeenCalledTimes(5);
  expect(maximumActive).toBe(2);
  expect(result.references.map(({ id }) => id)).toEqual([100, 101, 102, 103, 104]);
  expect(result.conflicts).toEqual([]);
});

test('keeps hydration conflicts available for the later conversation merge', async () => {
  const first = toolResult(parts(1)[0]);
  const output = first.tool_call.output;
  if (typeof output !== 'string') throw new Error('Invalid test tool output');
  const conflict = {
    ...first,
    tool_call: {
      ...first.tool_call,
      output: output.replace('system:task:100', 'system:other:100'),
    },
  };
  const fetchPart = jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(conflict);
  const result = await hydrateWorkReferences(parts(2), fetchPart, () => true);
  expect(result.references).toEqual([]);
  expect(result.conflicts).toEqual(['task:764:100']);
});

test('limits requests across simultaneously visible messages to two globally', async () => {
  let active = 0;
  let maximumActive = 0;
  const fetchPart = async (part: PreviewReferencePart) => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 0));
    active--;
    return toolResult(part);
  };

  await Promise.all([
    hydrateWorkReferences(parts(5), fetchPart, () => true),
    hydrateWorkReferences(
      parts(5).map((part) => ({ ...part, messageId: 'assistant-2' })),
      fetchPart,
      () => true,
    ),
  ]);

  expect(maximumActive).toBe(2);
});

test('drains cancelled queued messages so a later visible message still completes', async () => {
  const activeResolvers: Array<() => void> = [];
  let callCount = 0;
  const fetchPart = jest.fn((part: PreviewReferencePart) => {
    callCount++;
    if (callCount <= 2) {
      return new Promise<ToolCallPartResponse>((resolve) => {
        activeResolvers.push(() => resolve(toolResult(part)));
      });
    }
    return Promise.resolve(toolResult(part));
  });
  let cancelledMessageOne = true;
  let cancelledMessageTwo = true;

  const active = hydrateWorkReferences(parts(2), fetchPart, () => true);
  const cancelledOne = hydrateWorkReferences(
    parts(1).map((part) => ({ ...part, messageId: 'cancelled-1' })),
    fetchPart,
    () => cancelledMessageOne,
  ).catch((error: Error) => error.message);
  const cancelledTwo = hydrateWorkReferences(
    parts(1).map((part) => ({ ...part, messageId: 'cancelled-2' })),
    fetchPart,
    () => cancelledMessageTwo,
  ).catch((error: Error) => error.message);
  const visible = hydrateWorkReferences(
    parts(1).map((part) => ({ ...part, messageId: 'still-visible' })),
    fetchPart,
    () => true,
  );

  expect(fetchPart).toHaveBeenCalledTimes(2);
  cancelledMessageOne = false;
  cancelledMessageTwo = false;
  activeResolvers.forEach((resolve) => resolve());

  await expect(active.then((evidence) => evidence.references)).resolves.toHaveLength(2);
  await expect(active.then((evidence) => evidence.conflicts)).resolves.toEqual([]);
  await expect(cancelledOne).resolves.toBe('Work reference hydration paused');
  await expect(cancelledTwo).resolves.toBe('Work reference hydration paused');
  await expect(visible.then((evidence) => evidence.references)).resolves.toHaveLength(1);
  await expect(visible.then((evidence) => evidence.conflicts)).resolves.toEqual([]);
  expect(fetchPart).toHaveBeenCalledTimes(3);
});

test('does not start another batch after the visible message changes', async () => {
  let current = true;
  const fetchPart = jest.fn(async (part: PreviewReferencePart) => {
    if (fetchPart.mock.calls.length === 2) current = false;
    return toolResult(part);
  });

  await expect(hydrateWorkReferences(parts(5), fetchPart, () => current)).rejects.toThrow(
    'Work reference hydration paused',
  );
  expect(fetchPart).toHaveBeenCalledTimes(2);
});
