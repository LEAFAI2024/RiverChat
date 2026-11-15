import type { VoiceInputContext } from '../../../../vendor/voice/text-bridge/input';
import type { VoiceInputRow, VoiceInputRepository } from './input';
import { preserveVoiceInput, voiceInputMessageId } from './input';

const base = '00000000-0000-0000-0000-000000000000';
const context: VoiceInputContext = {
  source: 'livekit-chat-context-v1',
  selected_item_id: 'item_tail',
  items: [
    { item_id: 'item_prefix', text: 'If you compare France and USA,' },
    { item_id: 'item_tail', text: 'Which one is cheaper?' },
  ],
};
const input = {
  userId: 'owner',
  sessionId: 'session',
  conversationId: 'conversation',
  parentMessageId: base,
  text: context.items[1].text,
  context,
};

function storage() {
  const rows = new Map<string, VoiceInputRow>();
  const indexed = new Set<string>();
  const repository: VoiceInputRepository = {
    read: async (_owner, _conversation, id) => rows.get(id) ?? null,
    insert: async (_owner, row) => {
      if (!rows.has(row.messageId)) rows.set(row.messageId, { ...row });
      return rows.get(row.messageId)!;
    },
    attach: async (_owner, _conversation, ids) => {
      for (const id of ids) indexed.add(id);
    },
  };
  return { rows, indexed, repository };
}

it('preserves independent source items in one parent chain and retries without duplicates', async () => {
  const test = storage();
  const saved = await preserveVoiceInput(test.repository, input);
  const prefix = voiceInputMessageId(input.userId, input.sessionId, 'item_prefix');
  expect(saved.parentMessageId).toBe(prefix);
  expect(test.rows.get(prefix)?.text).toBe(context.items[0].text);
  expect(test.rows.get(saved.messageId)?.text).toBe(input.text);
  expect(await preserveVoiceInput(test.repository, input)).toEqual(saved);
  expect(test.rows.size).toBe(2);
  expect(test.indexed.size).toBe(2);
});

it('fails before dispatch permission when indexing fails and supports a complete retry', async () => {
  const test = storage();
  const failure = new Error('index unavailable');
  await expect(
    preserveVoiceInput(
      {
        ...test.repository,
        attach: async () => {
          throw failure;
        },
      },
      input,
    ),
  ).rejects.toBe(failure);
  expect(test.indexed.size).toBe(0);
  await preserveVoiceInput(test.repository, input);
  expect(test.rows.size).toBe(2);
  expect(test.indexed.size).toBe(2);
});

it('rejects changed source text and missing parent without overwriting stored input', async () => {
  const test = storage();
  await preserveVoiceInput(test.repository, input);
  const changed = {
    ...context,
    items: [{ ...context.items[0], text: 'different question' }, context.items[1]],
  };
  await expect(
    preserveVoiceInput(test.repository, { ...input, context: changed }),
  ).rejects.toMatchObject({ code: 'VOICE_INPUT_SOURCE_CONFLICT' });
  expect([...test.rows.values()][0].text).toBe(context.items[0].text);
  const empty = storage();
  await expect(
    preserveVoiceInput(empty.repository, { ...input, parentMessageId: 'missing' }),
  ).rejects.toMatchObject({ code: 'VOICE_INPUT_PARENT_INVALID' });
  expect(empty.rows.size).toBe(0);
  expect(voiceInputMessageId('other-owner', input.sessionId, 'item_prefix')).not.toBe(
    voiceInputMessageId(input.userId, input.sessionId, 'item_prefix'),
  );
});
