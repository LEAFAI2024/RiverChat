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

test('links numeric IDs only under explicitly typed Task and Work order table headers', () => {
  const children = transform([
    {
      type: 'table',
      children: [
        {
          type: 'tableRow',
          children: [
            { type: 'tableCell', children: [{ type: 'text', value: 'Task ID' }] },
            { type: 'tableCell', children: [{ type: 'text', value: 'Work order' }] },
            { type: 'tableCell', children: [{ type: 'text', value: 'Date' }] },
          ],
        },
        {
          type: 'tableRow',
          children: [
            { type: 'tableCell', children: [{ type: 'text', value: '1201' }] },
            { type: 'tableCell', children: [{ type: 'text', value: '1201' }] },
            { type: 'tableCell', children: [{ type: 'text', value: '1201' }] },
          ],
        },
      ],
    },
  ]);

  const cells = (children[0] as { children: Array<{ children: Array<{ children: unknown[] }> }> })
    .children[1].children;
  expect(cells[0].children[0]).toMatchObject({ type: 'link', url: 'leaf-work:task:1201' });
  expect(cells[1].children[0]).toMatchObject({ type: 'link', url: 'leaf-work:work_order:1201' });
  expect(cells[2].children[0]).toEqual({ type: 'text', value: '1201' });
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

test('marks formatted leading hash IDs only in an explicitly introduced subtask list', () => {
  const children = transform([
    { type: 'paragraph', children: [{ type: 'text', value: 'It has three subtasks:' }] },
    {
      type: 'list',
      children: [
        {
          type: 'listItem',
          children: [
            {
              type: 'paragraph',
              children: [
                { type: 'strong', children: [{ type: 'text', value: '#9458:' }] },
                { type: 'text', value: ' Record the restriction.' },
              ],
            },
          ],
        },
      ],
    },
  ]);
  expect(children[1]).toMatchObject({
    children: [
      {
        children: [
          {
            children: [
              {
                type: 'link',
                url: 'leaf-work:subtask:9458',
                children: [{ type: 'strong', children: [{ type: 'text', value: '#9458' }] }],
              },
              { type: 'strong', children: [{ type: 'text', value: ':' }] },
              { type: 'text', value: ' Record the restriction.' },
            ],
          },
        ],
      },
    ],
  });
});

test.each(['IDs:', 'Tasks:', 'Invoice numbers:', 'Subtasks are not returned.'])(
  'does not infer a subtask from %s',
  (intro) => {
    const list = {
      type: 'list',
      children: [
        {
          type: 'listItem',
          children: [
            { type: 'paragraph', children: [{ type: 'text', value: '#9458: description' }] },
          ],
        },
      ],
    };
    const before = JSON.parse(JSON.stringify(list));
    expect(
      transform([{ type: 'paragraph', children: [{ type: 'text', value: intro }] }, list])[1],
    ).toEqual(before);
  },
);

test('does not cross existing links, code, intervening paragraphs, or unsafe numeric IDs', () => {
  const children = transform([
    { type: 'paragraph', children: [{ type: 'text', value: 'Subtasks:' }] },
    { type: 'paragraph', children: [{ type: 'text', value: 'Other identifiers:' }] },
    {
      type: 'list',
      children: [
        {
          type: 'listItem',
          children: [
            { type: 'paragraph', children: [{ type: 'text', value: '#9458: unrelated' }] },
          ],
        },
      ],
    },
    { type: 'paragraph', children: [{ type: 'text', value: 'Subtasks:' }] },
    {
      type: 'list',
      children: [
        {
          type: 'listItem',
          children: [{ type: 'paragraph', children: [{ type: 'inlineCode', value: '#9458:' }] }],
        },
        {
          type: 'listItem',
          children: [
            {
              type: 'paragraph',
              children: [
                {
                  type: 'link',
                  url: 'https://example.test',
                  children: [{ type: 'text', value: '#9458:' }],
                },
              ],
            },
          ],
        },
        {
          type: 'listItem',
          children: [
            { type: 'paragraph', children: [{ type: 'text', value: '#9007199254740993: unsafe' }] },
          ],
        },
      ],
    },
  ]);
  expect(JSON.stringify(children)).not.toContain('leaf-work:subtask:');
});
