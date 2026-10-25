import type { WorkReference } from './work';
import { transformInlineWorkReferenceUrl } from './inlineReferences';

const subtask: WorkReference = {
  kind: 'subtask',
  groupId: '764',
  id: 9275,
  taskId: 2032,
  sourceId: 'verified-subtask-fixture',
  label: 'Verify contractor',
};

test('resolves the exact parent, Group and subtask without retaining the old host', () => {
  expect(
    transformInlineWorkReferenceUrl('http://127.0.0.1:33090/tasks/764/2032?subtask=9275', [
      subtask,
    ]),
  ).toBe('leaf-work:subtask:764:9275');
});

test.each([
  '/tasks/765/2032?subtask=9275',
  '/tasks/764/2033?subtask=9275',
  '/tasks/764/2032?subtask=9275&subtask=9275',
  '/tasks/764/2032?subtask=0',
  '/tasks/764/2032?subtask=9007199254740993',
  '/tasks/9007199254740993/2032?subtask=9275',
  '/tasks/764/9007199254740993?subtask=9275',
  '/work-orders/764/2032?subtask=9275',
  'https://example.test/tasks/764/2032?subtask=9275',
  'http://user:password@localhost/tasks/764/2032?subtask=9275',
])('keeps an unverified, malformed or external detail URL unchanged: %s', (href) => {
  expect(transformInlineWorkReferenceUrl(href, [subtask])).toBe(href);
});

test('does not pick one of conflicting source references', () => {
  const href = '/tasks/764/2032?subtask=9275';
  expect(transformInlineWorkReferenceUrl(href, [subtask, { ...subtask, sourceId: 'other' }])).toBe(
    href,
  );
});
