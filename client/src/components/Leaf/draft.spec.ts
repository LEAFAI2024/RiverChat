import { ContentTypes } from 'librechat-data-provider';
import { workDraftMessage } from '../../../test/workDraft';
import { findWorkDraft } from './draft';

const selected = { kind: 'subtask' as const, groupId: '764', id: 9275, taskId: 2032 };
const answer = workDraftMessage(selected, { action: 'Verified contractor' });

test('accepts an exact target from a completed structured draft tool result', () => {
  expect(findWorkDraft([answer], selected)).toEqual({
    messageId: 'answer',
    fields: { action: 'Verified contractor' },
  });
});

test('withholds a proposal while a streamed content slot is empty and accepts it once complete', () => {
  const content = [...(answer.content ?? [])];
  content.length += 1;
  expect(findWorkDraft([{ ...answer, content }], selected)).toBeNull();
  content.pop();
  expect(findWorkDraft([{ ...answer, content }], selected)?.fields).toEqual({
    action: 'Verified contractor',
  });
});

test('withholds a tool-call part until its streamed tool object exists', () => {
  const part = { ...(answer.content ?? [])[0] };
  Reflect.deleteProperty(part, 'tool_call');
  expect(findWorkDraft([{ ...answer, content: [part] }], selected)).toBeNull();
});

test('rejects a null content slot without offering a proposal or crashing', () => {
  const content = [...(answer.content ?? [])];
  Reflect.set(content, 0, null);
  expect(findWorkDraft([{ ...answer, content }], selected)).toBeNull();
});
test.each([
  { ...selected, id: 9276 },
  { ...selected, groupId: '765' },
  { ...selected, taskId: 2033 },
])('rejects the wrong target or parent %j', (target) => {
  expect(findWorkDraft([answer], target)).toBeNull();
});
test.each([
  { isCreatedByUser: true },
  { isUserSubmitted: true },
  { unfinished: true },
  { error: true },
  { userSubmittedPaths: ['/content'] },
])('rejects incomplete, failed or caller-authored results %j', (flag) => {
  expect(findWorkDraft([{ ...answer, ...flag }], selected)).toBeNull();
});
test('never parses proposals from prose, markdown, or another tool', () => {
  const output = JSON.stringify({
    success: true,
    reviewRequired: true,
    submitted: false,
    proposal: { target: selected, fields: { action: 'Change' } },
  });
  expect(findWorkDraft([{ ...answer, content: [], text: output }], selected)).toBeNull();
  expect(
    findWorkDraft([{ ...answer, content: [{ type: ContentTypes.TEXT, text: output }] }], selected),
  ).toBeNull();
  expect(
    findWorkDraft(
      [
        {
          ...answer,
          content: [{ type: ContentTypes.TOOL_CALL, tool_call: { name: 'external', output } }],
        },
      ],
      selected,
    ),
  ).toBeNull();
});
test.each([
  '{bad}',
  JSON.stringify({ success: false }),
  JSON.stringify({ success: true, submitted: true }),
  JSON.stringify({
    success: true,
    submitted: false,
    reviewRequired: true,
    proposal: { target: selected, fields: { photo_url: 'https://example.test/x' } },
  }),
])('rejects invalid or falsely submitted results %s', (output) => {
  expect(
    findWorkDraft(
      [
        {
          ...answer,
          content: [
            {
              type: ContentTypes.TOOL_CALL,
              tool_call: { name: 'leaf_prepare_work_update', output },
            },
          ],
        },
      ],
      selected,
    ),
  ).toBeNull();
});
test('a new answer or follow-up never revives the older proposal', () => {
  expect(
    findWorkDraft(
      [answer, { ...answer, messageId: 'new', content: [], text: 'Need clarification' }],
      selected,
    ),
  ).toBeNull();
  expect(
    findWorkDraft([answer, { ...answer, messageId: 'user', isCreatedByUser: true }], selected),
  ).toBeNull();
});
test('rejects conflicting proposals for the same record in one answer', () => {
  expect(
    findWorkDraft(
      [
        {
          ...answer,
          content: [
            ...(answer.content ?? []),
            ...(workDraftMessage(selected, { action: 'Another action' }).content ?? []),
          ],
        },
      ],
      selected,
    ),
  ).toBeNull();
});
