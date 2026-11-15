import { request } from 'librechat-data-provider';
import type { TurnRequest, VoiceInputContext } from '../../../vendor/voice/text-bridge/leaf-voice';
import { isVoiceInputContext } from '../../../vendor/voice/text-bridge/input';
import { createVoiceInput } from './input';

const text = 'Which one is cheaper?';
const context: VoiceInputContext = {
  source: 'livekit-chat-context-v1',
  selected_item_id: 'item_tail',
  items: [
    { item_id: 'item_prefix', text: 'If you compare France and USA,' },
    { item_id: 'item_tail', text },
  ],
};
const turn: TurnRequest = {
  contract_version: '1',
  type: 'turn.request',
  voice_session_id: '12345678-1234-4234-8234-123456789abc',
  request_id: '12345678-1234-4234-8234-123456789abd',
  platform_context_ref: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
  text,
  input_context: context,
};
const saved = {
  messageId: turn.request_id,
  parentMessageId: turn.voice_session_id,
  source_items: [
    {
      item_id: 'item_prefix',
      messageId: turn.voice_session_id,
      parentMessageId: turn.platform_context_ref,
    },
    { item_id: 'item_tail', messageId: turn.request_id, parentMessageId: turn.voice_session_id },
  ],
};
afterEach(() => jest.restoreAllMocks());

it('preserves source items before returning the exact persisted platform identities', async () => {
  const post = jest.spyOn(request, 'post').mockResolvedValue(saved);
  const input = createVoiceInput(() => turn.platform_context_ref, 1000);
  const result = await input.prepare(turn, new AbortController().signal);
  expect(result).toEqual({
    overrideUserMessageId: saved.messageId,
    parentMessageId: saved.parentMessageId,
  });
  expect(post.mock.calls[0][1]).toMatchObject({ text, input_context: context });
  post.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(input.prepare(turn, new AbortController().signal)).rejects.toThrow(
    'storage unavailable',
  );
});

it('requires an accepted same-session immutable prefix for a revision and fences answered requests', async () => {
  const post = jest.spyOn(request, 'post').mockResolvedValue(saved);
  const input = createVoiceInput(() => turn.platform_context_ref, 1000);
  const previous: TurnRequest = {
    ...turn,
    text: context.items[0].text,
    input_context: { ...context, selected_item_id: 'item_prefix', items: [context.items[0]] },
  };
  const revised: TurnRequest = {
    ...turn,
    request_id: '12345678-1234-4234-8234-123456789abe',
    input_context: { ...context, revision_of_request_id: previous.request_id },
  };
  await expect(input.prepare(revised, new AbortController().signal)).rejects.toThrow(
    'VOICE_INPUT_REVISION_INVALID',
  );
  expect(post).not.toHaveBeenCalled();
  input.accept(previous);
  await input.prepare(revised, new AbortController().signal);
  input.finish(previous.request_id);
  post.mockClear();
  await expect(input.prepare(revised, new AbortController().signal)).rejects.toThrow(
    'VOICE_INPUT_REVISION_INVALID',
  );
  expect(post).not.toHaveBeenCalled();
});

it('accepts separate SDK source items without changing or joining their text', () => {
  const before = JSON.stringify(context);
  expect(isVoiceInputContext(context, text)).toBe(true);
  expect(JSON.stringify(context)).toBe(before);
});

it('rejects duplicate identities, changed selection, invalid source and excess data', () => {
  const invalid = [
    { ...context, source: 'browser-caption' },
    { ...context, selected_item_id: 'item_prefix' },
    { ...context, items: [context.items[1], context.items[1]] },
    { ...context, items: [{ item_id: 'item tail', text }] },
    { ...context, items: [{ item_id: 'item_tail', text: ' ' }] },
    { ...context, revision_of_request_id: 'unknown' },
    { ...context, extra: 'unexpected' },
    { ...context, items: [{ item_id: 'item_tail', text, extra: true }] },
    { ...context, items: [{ item_id: 'item_prefix', text: '中'.repeat(2731) }, context.items[1]] },
    { ...context, items: Array.from({ length: 17 }, (_, i) => ({ item_id: `item_${i}`, text })) },
  ];
  for (const value of invalid) expect(isVoiceInputContext(value, text)).toBe(false);
  expect(isVoiceInputContext(context, ` ${text}`)).toBe(false);
});

it('places every preserved prefix in the visible native history before the selected tail is submitted', async () => {
  jest.spyOn(request, 'post').mockResolvedValue(saved);
  const input = createVoiceInput(
    () => turn.platform_context_ref,
    1000,
    () => [],
  );
  const result = await input.prepare(turn, new AbortController().signal);
  expect(result.overrideMessages).toEqual([
    {
      messageId: saved.parentMessageId,
      parentMessageId: turn.platform_context_ref,
      conversationId: turn.platform_context_ref,
      sender: 'User',
      isCreatedByUser: true,
      text: context.items[0].text,
    },
  ]);
});
