import { leafWorkDraftSchema, parseLeafWorkDraft } from './workdraft';

const target = { kind: 'subtask', groupId: '764', id: 9275, taskId: 2032 };
test.each([
  { action: 'Verified contractor' },
  { status: 'require_approval', approval: 'review' },
  { action: '' },
])('accepts explicitly reviewed subtask fields %j', (fields) => {
  expect(parseLeafWorkDraft({ target, fields })).toEqual({ target, fields });
});
test.each([
  { photo_url: 'https://example.test/image.png' },
  { updated_by_user_id: '123' },
  { status: 'done' },
  { priority: 'urgent' },
  { approval: 'yes' },
  {},
  { action: null },
  { action: 123 },
  { name: 'Wrong kind' },
])('rejects unsupported or invalid fields %j', (fields) => {
  expect(leafWorkDraftSchema.safeParse({ target, fields }).success).toBe(false);
  expect(parseLeafWorkDraft({ target, fields })).toBeNull();
});
test.each([
  { ...target, taskId: undefined },
  { ...target, groupId: '0' },
  { ...target, id: -1 },
  { ...target, groupId: '9007199254740993' },
])('requires exact safe positive identities %j', (target) => {
  expect(parseLeafWorkDraft({ target, fields: { action: 'Change' } })).toBeNull();
});
test('preserves Work Order normal priority and completion confirmation instead of task enum values', () => {
  const target = { kind: 'work_order', groupId: '764', id: 1164 };
  const fields = { status: 'completed_awaiting_confirmation', priority: 'normal' };
  expect(parseLeafWorkDraft({ target, fields })).toEqual({ target, fields });
  expect(parseLeafWorkDraft({ target, fields: { priority: 'medium' } })).toBeNull();
});
test('limits content without truncation or invented defaults', () => {
  const target = { kind: 'task', groupId: '764', id: 2032 };
  expect(parseLeafWorkDraft({ target, fields: { description: 'x'.repeat(10001) } })).toBeNull();
  expect(parseLeafWorkDraft({ target, fields: { name: '   ' } })).toBeNull();
  expect(parseLeafWorkDraft({ target, fields: { description: 'Only this' } })?.fields).toEqual({
    description: 'Only this',
  });
});
