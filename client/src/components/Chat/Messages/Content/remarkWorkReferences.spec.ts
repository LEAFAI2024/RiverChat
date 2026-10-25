import remarkWorkReferences from './remarkWorkReferences';

const transform = (children: Array<Record<string, unknown>>) => {
  const tree = { type: 'root', children } as { type: string; children: Record<string, unknown>[] };
  remarkWorkReferences()(tree as never);
  return tree.children;
};

test('marks only explicit Task, Subtask, Work Order, and subtask step identifiers', () => {
  const children = transform([
    { type: 'text', value: 'Parent task 2124; 9512 · Step 1; Work Order #1224.' },
  ]);

  expect(children).toEqual([
    {
      type: 'link',
      url: 'leaf-work:task:2124',
      title: null,
      children: [{ type: 'text', value: 'Parent task 2124' }],
    },
    { type: 'text', value: '; ' },
    {
      type: 'link',
      url: 'leaf-work:subtask:9512',
      title: null,
      children: [{ type: 'text', value: '9512 · Step 1' }],
    },
    { type: 'text', value: '; ' },
    {
      type: 'link',
      url: 'leaf-work:work_order:1224',
      title: null,
      children: [{ type: 'text', value: 'Work Order #1224' }],
    },
    { type: 'text', value: '.' },
  ]);
});

test('does not turn unrelated numbers, existing links, or code nodes into references', () => {
  const children = transform([
    { type: 'text', value: '13 tasks on 22 Oct.' },
    {
      type: 'link',
      url: 'https://example.test/Task-12',
      children: [{ type: 'text', value: 'Task #12' }],
    },
    { type: 'inlineCode', value: 'Task #17' },
  ]);

  expect(children).toEqual([
    { type: 'text', value: '13 tasks on 22 Oct.' },
    {
      type: 'link',
      url: 'https://example.test/Task-12',
      children: [{ type: 'text', value: 'Task #12' }],
    },
    { type: 'inlineCode', value: 'Task #17' },
  ]);
});

test('combines prose and formatted IDs while preserving emphasis and excluding code boundaries', () => {
  const children = transform([
    { type: 'text', value: 'Work Order ' },
    { type: 'strong', children: [{ type: 'text', value: '#1201' }] },
    { type: 'text', value: '; subtask ' },
    { type: 'emphasis', children: [{ type: 'text', value: '9459' }] },
    { type: 'text', value: '; Task ' },
    { type: 'inlineCode', value: '#17' },
  ]);
  expect(children[0]).toMatchObject({
    type: 'link',
    url: 'leaf-work:work_order:1201',
    children: [
      { type: 'text', value: 'Work Order ' },
      { type: 'strong', children: [{ type: 'text', value: '#1201' }] },
    ],
  });
  expect(children[2]).toMatchObject({ type: 'link', url: 'leaf-work:subtask:9459' });
  expect(children.at(-1)).toEqual({ type: 'inlineCode', value: '#17' });
});
