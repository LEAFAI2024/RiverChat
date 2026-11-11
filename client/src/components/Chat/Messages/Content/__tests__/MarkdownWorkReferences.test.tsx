import React from 'react';
import remarkGfm from 'remark-gfm';
import { dataService } from 'librechat-data-provider';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ContentTypes, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import type { WorkReference, WorkReferenceEvidence } from '~/components/Chat/Selection/work';
import {
  referencesFromMessages as messageEvidence,
  selectableWorkReferences,
} from '~/components/Chat/Selection/work';
import { InlineWorkReferencesProvider } from '~/components/Chat/Selection/inlineReferences';
import PreviewReferenceLoader from '~/components/Chat/Selection/PreviewReferenceLoader';
import { WorkSelectionProvider } from '~/components/Chat/Selection/context';
import { a as MarkdownAnchor } from '../MarkdownComponents';
import remarkWorkReferences from '../remarkWorkReferences';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { legacyWorkOutput } from 'test/workLegacy';
import MarkdownBlocks from '../MarkdownBlocks';

const mockOpenForEditing = jest.fn();
const mockUseHasAccess = jest.mocked(useHasAccess);
const referencesFromMessages = (...args: Parameters<typeof messageEvidence>) =>
  selectableWorkReferences(messageEvidence(...args));

jest.mock('~/components/Messages/Content/Mermaid', () => ({
  __esModule: true,
  default: () => null,
  MermaidErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('~/components/Messages/Content/CodeBlock', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('~/Providers', () => ({
  ArtifactProvider: ({ children }: { children: React.ReactNode }) => children,
  CodeBlockProvider: ({ children }: { children: React.ReactNode }) => children,
  useCodeBlockContext: () => ({
    getNextIndex: () => 0,
    getNextMermaidIndex: () => 0,
    resetCounter: jest.fn(),
  }),
  useMediaContext: () => ({ attachmentsByName: new Map() }),
}));

jest.mock('~/utils', () => ({
  handleDoubleClick: jest.fn(),
  triggerDownload: jest.fn(),
  resolveInlineMedia: jest.fn(),
  toAbsoluteFilePath: jest.fn(),
}));

jest.mock('~/components/Chat/Selection/context', () => ({
  ...jest.requireActual('~/components/Chat/Selection/context'),
  useWorkSelection: () => ({
    ...jest.requireActual('~/components/Chat/Selection/context').useWorkSelection(),
    openForEditing: mockOpenForEditing,
  }),
}));

jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: jest.fn(() => true),
}));

jest.mock('~/Providers/MessagePartsHostContext', () => ({
  useMessagePartsHost: () => ({
    useUser: () => ({ id: 'user-1' }),
    useToast: () => jest.fn(),
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/data-provider', () => ({
  useFileDownload: () => ({ refetch: jest.fn() }),
}));

const task: WorkReference = {
  kind: 'task',
  groupId: '764',
  id: 17,
  sourceId: 'capture-task-1',
  label: 'Water leak follow-up',
};

function renderMarkdown(content: string, references: readonly WorkReference[]) {
  return render(
    <InlineWorkReferencesProvider references={references}>
      <MarkdownBlocks
        content={content}
        streaming={false}
        remarkPlugins={[remarkGfm, remarkWorkReferences]}
        rehypePlugins={[]}
        components={{ a: MarkdownAnchor }}
      />
    </InlineWorkReferencesProvider>,
  );
}

test('opens hash-only IDs in an explicitly labeled subtask list using exact source parent evidence', () => {
  const subtask: WorkReference = {
    ...task,
    kind: 'subtask',
    id: 9458,
    taskId: 2104,
    sourceId: 'capture-subtask-9458',
  };
  renderMarkdown(
    'It has three subtasks:\n\n- **#9458:** Record the restriction.\n- **#9460:** No verified result.',
    [subtask],
  );
  fireEvent.click(screen.getByRole('button', { name: /#9458/ }));
  expect(mockOpenForEditing).toHaveBeenCalledWith(subtask);
  expect(screen.queryByRole('button', { name: /#9460/ })).not.toBeInTheDocument();
});

test('a Task with the same numeric ID cannot supply evidence for a hash-only Subtask', () => {
  renderMarkdown('It has three subtasks:\n\n- **#9458:** Record the restriction.', [
    { ...task, id: 9458 },
  ]);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('opens a typed parent Task from historical Subtask evidence without guessing a Work Order', () => {
  const messages: TMessage[] = [
    {
      messageId: 'historical-subtasks',
      conversationId: 'chat',
      parentMessageId: null,
      text: '',
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            name: 'leaf_query_local_work_sql',
            output: legacyWorkOutput(
              JSON.stringify({
                success: true,
                data: {
                  scope: 'authorized_group_system_captures',
                  groupId: '764',
                  selectableReferences: [
                    {
                      kind: 'subtask',
                      groupId: '764',
                      id: 9512,
                      taskId: 2124,
                      sourceId: 'system:subtask:2124:9512',
                      label: 'Contact contractor',
                    },
                  ],
                },
              }),
            ),
          },
        },
      ],
    },
  ];
  render(
    <WorkSelectionProvider messages={messages}>
      <MarkdownBlocks
        content="Parent task **2124**. Subtask #9512. WO #2124 is unverified."
        streaming={false}
        remarkPlugins={[remarkGfm, remarkWorkReferences]}
        rehypePlugins={[]}
        components={{ a: MarkdownAnchor }}
      />
    </WorkSelectionProvider>,
  );
  const parent = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_task #2124',
  });
  fireEvent.click(parent);
  expect(mockOpenForEditing).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'task',
      groupId: '764',
      id: 2124,
      scope: 'authorized_group_system_captures',
    }),
  );
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_work_order #2124',
    }),
  ).not.toBeInTheDocument();
});

test('links repeated work identifiers across emphasis boundaries to the same typed target', () => {
  const order: WorkReference = {
    ...task,
    kind: 'work_order',
    id: 1201,
    sourceId: 'system:work-order:1201',
    label: 'Access restriction',
  };
  const subtask: WorkReference = {
    ...task,
    kind: 'subtask',
    id: 9459,
    taskId: 2104,
    sourceId: 'system:subtask:9459',
  };
  renderMarkdown(
    'Work Order #1201. Work Order **#1201** is in progress. Linked subtask **9459**. Task **#1201** remains unverified.',
    [order, subtask],
  );
  const orders = screen.getAllByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_work_order #1201',
  });
  expect(orders).toHaveLength(2);
  // Markdown's prose-bold color must not override the reference's theme accent.
  for (const button of orders)
    expect(button).toHaveClass('**:text-inherit!', 'text-accent-primary');
  for (const button of orders) fireEvent.click(button);
  expect(mockOpenForEditing.mock.calls.slice(-2).map(([reference]) => reference)).toEqual([
    order,
    order,
  ]);
  expect(orders[1].querySelector('strong')).toHaveTextContent('#1201');
  expect(screen.getByText('9459').closest('button')).toHaveClass('**:text-inherit!');
  expect(screen.getByText('9459').closest('button')).toBeInTheDocument();
  expect(screen.getAllByText('#1201', { selector: 'strong' }).at(-1)?.closest('button')).toBeNull();
});

test('does not render a parent button after conversation sources conflict', () => {
  const taskMessage = (capture: string): TMessage => ({
    messageId: capture,
    conversationId: 'chat',
    parentMessageId: null,
    text: '',
    isCreatedByUser: false,
    content: [
      {
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          name: 'leaf_get_captured_task',
          output: JSON.stringify({
            success: true,
            data: {
              capture_id: capture,
              group_id: '764',
              task_id: 2124,
              name: 'Parent',
            },
          }),
        },
      },
    ],
  });
  const subtaskMessage: TMessage = {
    ...taskMessage('subtasks'),
    content: [
      {
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          name: 'leaf_query_local_work_sql',
          output: JSON.stringify({
            success: true,
            data: {
              scope: 'authorized_group_system_captures',
              groupId: '764',
              selectableReferences: [
                {
                  kind: 'subtask',
                  groupId: '764',
                  id: 9512,
                  taskId: 2124,
                  sourceId: 'system:subtask:2124:9512',
                  label: 'Contact contractor',
                },
              ],
            },
          }),
        },
      },
    ],
  };
  render(
    <WorkSelectionProvider
      messages={[taskMessage('capture-a'), taskMessage('capture-b'), subtaskMessage]}
    >
      <MarkdownBlocks
        content="Parent task 2124. Subtask #9512."
        streaming={false}
        remarkPlugins={[remarkGfm, remarkWorkReferences]}
        rehypePlugins={[]}
        components={{ a: MarkdownAnchor }}
      />
    </WorkSelectionProvider>,
  );
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2124',
    }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_subtask #9512',
    }),
  ).toBeInTheDocument();
});

test('first render links a historical table from exact preview metadata without scrolling or full-part requests', () => {
  const getPart = jest.spyOn(dataService, 'getToolCallPart');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const metadata = JSON.stringify({
    success: true,
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      selectableReferences: [
        {
          kind: 'work_order',
          groupId: '764',
          id: 1253,
          sourceId: 'system:work_order:1253',
          label: 'Leak inspection',
        },
      ],
    },
  });
  const messages = [
    {
      messageId: 'source-message',
      conversationId: 'chat',
      parentMessageId: null,
      text: '',
      isCreatedByUser: false,
      isUserSubmitted: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            id: 'call',
            name: 'leaf_query_local_work_sql',
            output: '{clipped',
            outputTruncated: true,
            workReferenceOutput: metadata,
          },
        },
      ],
    },
  ] as TMessage[];
  render(
    <QueryClientProvider client={queryClient}>
      <WorkSelectionProvider messages={messages}>
        <PreviewReferenceLoader message={messages[0]} />
        <MarkdownBlocks
          content={'| WO ID | Title |\n| --- | --- |\n| 1253 | Leak inspection |'}
          streaming={false}
          remarkPlugins={[remarkGfm, remarkWorkReferences]}
          rehypePlugins={[]}
          components={{ a: MarkdownAnchor }}
        />
      </WorkSelectionProvider>
    </QueryClientProvider>,
  );
  const link = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_work_order #1253',
  });
  fireEvent.click(link);
  expect(mockOpenForEditing).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'work_order', id: 1253 }),
  );
  expect(getPart).not.toHaveBeenCalled();
  queryClient.clear();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockUseHasAccess.mockReturnValue(true);
});

test.each([
  [task, 'Task'],
  [{ ...task, kind: 'subtask' as const, id: 18, taskId: 17 }, 'Subtask'],
  [{ ...task, kind: 'work_order' as const, id: 1253 }, 'WO'],
])('opens typed leaf URI table links against exact verified source: %s', (reference, prefix) => {
  renderMarkdown(
    `| ID | Date | Title | Priority / status | Work requested |\n|---|---|---|---|---|\n| [${reference.id}](leaf://${reference.kind}/${reference.id}) | 23 Oct | Inspection | High | Inspect site |`,
    [reference],
  );
  const button = screen.getByRole('button');
  expect(button).toHaveTextContent(`${prefix} #${reference.id}`);
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(reference);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test.each([
  [[], 'leaf://work_order/17'],
  [[task], 'leaf://work_order/17'],
  [[task, { ...task, groupId: '765' }], 'leaf://task/17'],
  [[task], 'leaf://task/17?group=764'],
  [[task], 'leaf://task/9007199254740992'],
])('keeps unverified, ambiguous or noncanonical leaf URIs inert: %s', (references, href) => {
  renderMarkdown(`| Task ID |\n|---|\n| [17](${href}) |`, references);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test.each([
  ['Task ID', '', task],
  ['Subtask ID', '', { ...task, kind: 'subtask' as const, id: 18, taskId: 17 }],
  ['WO ID', '', { ...task, kind: 'work_order' as const, id: 19 }],
  ['ID', 'Work requested', { ...task, kind: 'work_order' as const, id: 1201 }],
])('opens a source-backed numeric ID in a %s table column', (header, extraHeader, reference) => {
  renderMarkdown(
    `| ${header} | ${extraHeader || 'Title'} |\n| --- | --- |\n| ${reference.id} | Inspect site |`,
    [reference],
  );
  fireEvent.click(screen.getByRole('button'));
  expect(mockOpenForEditing).toHaveBeenCalledWith(reference);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('keeps a Work Order table ID distinct from a Task with the same number', () => {
  const order: WorkReference = { ...task, kind: 'work_order', sourceId: 'verified-order-17' };
  renderMarkdown('| ID | Work requested |\n| --- | --- |\n| 17 | Inspect site |', [task, order]);
  const button = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_work_order #17',
  });
  expect(button).toHaveTextContent('WO #17');
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(order);
});

test.each([
  ['ID', 'Title', [task]],
  ['WO ID', 'Title', [task]],
  ['Task ID', 'Title', []],
  ['Task ID', 'Title', [task, { ...task, groupId: '765' }]],
])(
  'keeps unknown, unrelated or ambiguous numeric table IDs inert: %s',
  (header, extraHeader, references) => {
    renderMarkdown(
      `| ${header} | ${extraHeader} |\n| --- | --- |\n| 17 | Inspect site |`,
      references,
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  },
);

test.each([
  [task, '/tasks/764/17'],
  [task, 'http://127.0.0.1:33090/tasks/764/17'],
  [{ ...task, kind: 'subtask' as const, id: 18, taskId: 17 }, '/tasks/764/17?subtask=18'],
  [{ ...task, kind: 'work_order' as const, id: 19 }, '/work-orders/764/19'],
])('opens a verified legacy detail link inside the chat: %s', (reference, href) => {
  renderMarkdown(`[View details](${href})`, [reference]);
  fireEvent.click(screen.getByRole('button'));
  expect(mockOpenForEditing).toHaveBeenCalledWith(reference);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test.each([
  [[], '/tasks/764/17'],
  [[task], '/tasks/765/17'],
  [[task], '/work-orders/764/17'],
  [[{ ...task, kind: 'subtask' as const, id: 18, taskId: 16 }], '/tasks/764/17?subtask=18'],
  [[task], 'https://example.test/tasks/764/17'],
])('preserves ordinary link handling without an exact internal source match: %s', (refs, href) => {
  renderMarkdown(`[View details](${href})`, refs);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'View details' })).toHaveAttribute('href', href);
  expect(mockOpenForEditing).not.toHaveBeenCalled();
});

test.each([
  [task, 'Task #17'],
  [{ ...task, kind: 'subtask' as const, id: 18 }, 'Subtask #18'],
  [{ ...task, kind: 'work_order' as const, id: 19 }, 'Work Order #19'],
])('renders a source-backed work ID as a view button: %s', (reference, content) => {
  renderMarkdown(content, [reference]);

  const button = screen.getByRole('button');
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(reference);
});

test('renders source-backed Work Order IDs in labeled ID prose as view buttons', () => {
  const order: WorkReference = {
    ...task,
    kind: 'work_order',
    id: 1201,
    sourceId: 'system:work-order:1201',
    label: 'Security access restriction briefing - Unit B-14-6',
  };
  renderMarkdown(
    '- **ID：1201**\n\n- **ID：1201** — Security access restriction briefing - Unit B-14-6',
    [order],
  );

  const buttons = screen.getAllByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_work_order #1201',
  });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) fireEvent.click(button);
  expect(mockOpenForEditing.mock.calls.slice(-2).map(([reference]) => reference)).toEqual([
    order,
    order,
  ]);
});

test('resolves generated work links without a Group only when the source-backed ID is unique', () => {
  const otherGroupTask = { ...task, groupId: '765' };
  renderMarkdown('Task #17', [task, otherGroupTask]);

  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByText('Task #17')).toBeInTheDocument();
});

test('turns an explicitly linked source-backed Subtask ID into an in-chat editor button', () => {
  const subtask: WorkReference = {
    kind: 'subtask',
    groupId: '764',
    taskId: 2104,
    id: 9458,
    sourceId: 'capture-subtask-9458',
    label: 'Inspect the affected unit',
  };
  renderMarkdown('[9458 · Step 1](http://127.0.0.1:33090/c/chat-id)', [subtask]);

  const button = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_subtask #9458',
  });
  expect(button).toHaveClass('text-accent-primary', 'underline', 'focus-visible:ring-2');
  expect(button).toHaveTextContent('9458 · Step 1');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(subtask);
});

test('keeps an earlier tool result linked after the assistant reply is reloaded', () => {
  const references = referencesFromMessages([
    {
      isCreatedByUser: false,
      isUserSubmitted: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            name: 'leaf_get_captured_task',
            output: JSON.stringify({
              success: true,
              data: {
                capture_id: 'capture-task-2104',
                group_id: '764',
                task_id: 2104,
                name: 'Visitor access restriction',
                subtasks: [{ subtask_id: 9458, payload: { action: 'Record the restriction' } }],
              },
            }),
          },
        },
      ],
    },
    {
      isCreatedByUser: false,
      isUserSubmitted: false,
      content: [
        {
          type: ContentTypes.TEXT,
          text: '[9458 · Step 1](http://127.0.0.1:33090/c/chat-id)',
        },
      ],
    },
  ]);

  renderMarkdown('[9458 · Step 1](http://127.0.0.1:33090/c/chat-id)', references);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.getByRole('button')).toHaveTextContent('9458 · Step 1');
});

test('renders plain task and subtask references from the current verified tool result', () => {
  const references = referencesFromMessages([
    {
      isCreatedByUser: false,
      isUserSubmitted: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            name: 'leaf_get_captured_task',
            output: JSON.stringify({
              success: true,
              data: {
                capture_id: 'capture-task-2095',
                group_id: '764',
                task_id: 2095,
                name: 'Unauthorised storage',
                subtasks: [
                  {
                    subtask_id: 9436,
                    payload: { action: 'Inspect, document, and clear the boxes.' },
                  },
                ],
              },
            }),
          },
        },
      ],
    },
  ]);

  renderMarkdown(
    'Parent task 2095 · 9436 · Step 1 · Medium — Inspect, document, and clear the boxes.',
    references,
  );

  const button = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_subtask #9436',
  });
  expect(button).toHaveClass('text-accent-primary', 'underline', 'focus-visible:ring-2');
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(references.find(({ id }) => id === 9436));
});

test('links a plain WO abbreviation only when it resolves to one verified Work Order', () => {
  const workOrder: WorkReference = {
    kind: 'work_order',
    groupId: '764',
    id: 1239,
    sourceId: 'system:work_order:1239',
    label: 'Long range reader fault',
  };
  renderMarkdown('Linked WO 1239.', [workOrder]);

  const viewButton = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_work_order #1239',
  });
  expect(viewButton).toHaveTextContent('WO 1239');
  fireEvent.click(viewButton);
  expect(mockOpenForEditing).toHaveBeenCalledWith(workOrder);
});

test('keeps source-backed work references clickable without update permission', () => {
  mockUseHasAccess.mockReturnValue(false);
  const subtask: WorkReference = {
    kind: 'subtask',
    groupId: '764',
    taskId: 2104,
    id: 9458,
    sourceId: 'capture-subtask-9458',
    label: 'Record the visitor restriction',
  };

  renderMarkdown('9458 · Step 1', [subtask]);

  const viewButton = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_subtask #9458',
  });
  expect(viewButton).toHaveClass('text-accent-primary', 'underline', 'focus-visible:ring-2');
  fireEvent.click(viewButton);
  expect(mockOpenForEditing).toHaveBeenCalledWith(subtask);
});

test('connects conversation source references to the inline renderer', () => {
  const messages = [
    {
      messageId: 'assistant-with-work-result',
      conversationId: 'conversation-1',
      parentMessageId: null,
      text: '',
      isCreatedByUser: false,
      isUserSubmitted: false,
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            id: 'tool-1',
            name: 'leaf_query_local_work_sql',
            output: JSON.stringify({
              success: true,
              data: {
                scope: 'authorized_group_system_captures',
                groupId: '764',
                selectableReferences: [
                  {
                    kind: 'subtask',
                    groupId: '764',
                    id: 9458,
                    taskId: 2104,
                    sourceId: 'system:subtask:2104:9458',
                    label: 'Record the visitor restriction',
                  },
                ],
              },
            }),
          },
        },
      ],
    },
  ] satisfies TMessage[];

  render(
    <WorkSelectionProvider messages={messages}>
      <MarkdownBlocks
        content="9458 · Step 1 · Medium"
        streaming={false}
        remarkPlugins={[remarkWorkReferences]}
        rehypePlugins={[]}
        components={{ a: MarkdownAnchor }}
      />
    </WorkSelectionProvider>,
  );

  const button = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_subtask #9458',
  });
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'subtask', groupId: '764', id: 9458, taskId: 2104 }),
  );
});

test.each([false, true])(
  'loads authorized tool detail and restores old message editor buttons (historical clipping: %s)',
  async (legacy) => {
    const sourceOutput = JSON.stringify({
      success: true,
      data: {
        scope: 'authorized_group_system_captures',
        groupId: '764',
        selectableReferences: [
          {
            kind: 'task',
            groupId: '764',
            id: 2124,
            sourceId: 'system:task:2124',
            label: 'Follow up on inspection reports',
          },
          {
            kind: 'subtask',
            groupId: '764',
            id: 9512,
            taskId: 2124,
            sourceId: 'system:subtask:2124:9512',
            label: 'Contact the contractor',
          },
        ],
      },
    });
    const output = legacy ? legacyWorkOutput(sourceOutput) : sourceOutput;
    const getPart = jest.spyOn(dataService, 'getToolCallPart').mockResolvedValue({
      conversationId: 'conversation-1',
      messageId: 'assistant-1',
      partIndex: 0,
      tool_call: {
        id: 'call-1',
        name: 'leaf_query_local_work_sql',
        output,
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const oldCacheKey = [
      QueryKeys.toolCallPart,
      'conversation-1',
      'assistant-1',
      'inline-work-references',
    ];
    queryClient.setQueryData(oldCacheKey, []);
    const targetRef = React.createRef<HTMLDivElement>();
    const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
    let observedTarget: Element | undefined;
    class LongMessageObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe = (target: Element) => {
        observedTarget = target;
        const isMessageBody = target.getAttribute('data-testid') === 'message-body';
        const bounds = isMessageBody
          ? { top: -1838.524, bottom: 513.586 }
          : { top: -1834.526, bottom: -1833.529 };
        const isIntersecting = bounds.top < 674 && bounds.bottom > 0;
        this.callback(
          [{ target, isIntersecting } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      };

      unobserve = jest.fn();
      disconnect = jest.fn();
      takeRecords = () => [];
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      writable: true,
      value: LongMessageObserver,
    });
    const messages = [
      {
        messageId: 'assistant-1',
        conversationId: 'conversation-1',
        parentMessageId: null,
        text: '',
        isCreatedByUser: false,
        isUserSubmitted: false,
        content: [
          {
            type: ContentTypes.TOOL_CALL,
            agentId: 'agent-1',
            tool_call: {
              id: 'call-1',
              name: 'leaf_query_local_work_sql',
              output: '{"success":true,"data":{"scope":"authorized_group_system_captures"',
              outputTruncated: true,
              outputLength: output.length,
            },
          },
        ],
      },
    ] satisfies TMessage[];

    render(
      <QueryClientProvider client={queryClient}>
        <WorkSelectionProvider messages={messages}>
          <div ref={targetRef} data-testid="message-body">
            <PreviewReferenceLoader message={messages[0]} targetRef={targetRef} />
            <MarkdownBlocks
              content="Parent task 2124 · 9512 · Step 1"
              streaming={false}
              remarkPlugins={[remarkWorkReferences]}
              rehypePlugins={[]}
              components={{ a: MarkdownAnchor }}
            />
          </div>
        </WorkSelectionProvider>
      </QueryClientProvider>,
    );

    expect(observedTarget).toBe(targetRef.current);
    expect(observedTarget).toHaveAttribute('data-testid', 'message-body');

    const taskButton = await screen.findByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2124',
    });
    expect(
      await screen.findByRole('button', {
        name: 'com_ui_view com_ui_leaf_work_type_subtask #9512',
      }),
    ).toBeInTheDocument();
    fireEvent.click(taskButton);
    await waitFor(() =>
      expect(mockOpenForEditing).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'task', groupId: '764', id: 2124 }),
      ),
    );
    const cachedEntry = queryClient
      .getQueriesData<WorkReferenceEvidence>([QueryKeys.toolCallPart])
      .find(([key]) => key.includes('inline-work-reference-evidence-v1'));
    const cachedEvidence = cachedEntry?.[1];
    expect(cachedEvidence?.references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'task', id: 2124 }),
        expect.objectContaining({ kind: 'subtask', id: 9512 }),
      ]),
    );
    expect(cachedEvidence?.conflicts).toEqual([]);
    expect(cachedEvidence).not.toHaveProperty('tool_call');
    expect(queryClient.getQueryData(oldCacheKey)).toEqual([]);
    expect(getPart).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      messageId: 'assistant-1',
      partIndex: 0,
      toolCallId: 'call-1',
      agentId: 'agent-1',
    });
    queryClient.clear();
    if (previousObserver) {
      Object.defineProperty(globalThis, 'IntersectionObserver', previousObserver);
    } else {
      Reflect.deleteProperty(globalThis, 'IntersectionObserver');
    }
  },
);

test('does not navigate when an explicit work-ID link has no verified source reference', () => {
  renderMarkdown('[Subtask #18](http://127.0.0.1:33090/c/chat-id)', []);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByText('Subtask #18')).toBeInTheDocument();
});

test.each([
  ['no source reference', [], 'Task #17'],
  ['ambiguous groups', [task, { ...task, groupId: '765' }], 'Task #17'],
  ['authored wrong-group internal URL', [task], '[Task #17](leaf-work:task:765:17)'],
  ['dangerous protocol', [task], '[open](javascript:alert(1))'],
] as const)('%s never opens an editor', (_label, references, content) => {
  renderMarkdown(content, references);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(mockOpenForEditing).not.toHaveBeenCalled();
});

test('renders unresolved generated and empty links as inert text, not new-page links', () => {
  renderMarkdown('[Task #17](leaf-work:task:17) [empty]()', []);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByText('Task #17')).toBeInTheDocument();
  expect(screen.getByText('empty')).toBeInTheDocument();
});

test('keeps a source-backed work reference viewable without update permission', () => {
  mockUseHasAccess.mockReturnValue(false);
  renderMarkdown('Task #17', [task]);
  const viewButton = screen.getByRole('button', {
    name: 'com_ui_view com_ui_leaf_work_type_task #17',
  });
  fireEvent.click(viewButton);
  expect(mockOpenForEditing).toHaveBeenCalledWith(task);
});

test('keeps ordinary safe URLs on react-markdown default handling', () => {
  renderMarkdown('[external](https://example.test/path)', [task]);
  expect(screen.getByRole('link', { name: 'external' })).toHaveAttribute(
    'href',
    'https://example.test/path',
  );
  expect(screen.getByRole('link', { name: 'external' })).toHaveAttribute('target', '_blank');
});

test.each(['/notebook?note=abc%2F123', `${window.location.origin}/notebook?note=abc%2F123`])(
  'opens a notebook link in the current app without reloading: %s',
  (href) => {
    function Location() {
      const location = useLocation();
      return <span data-testid="location">{location.pathname + location.search}</span>;
    }
    render(
      <MemoryRouter initialEntries={['/c/current']}>
        <MarkdownAnchor href={href}>{'View note'}</MarkdownAnchor>
        <Location />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'View note' });
    expect(link).not.toHaveAttribute('target', '_blank');
    fireEvent.click(link);
    expect(screen.getByTestId('location')).toHaveTextContent('/notebook?note=abc%2F123');
  },
);

test('keeps another site’s notebook link external', () => {
  renderMarkdown('[external notebook](https://example.test/notebook?note=abc)', []);
  expect(screen.getByRole('link', { name: 'external notebook' })).toHaveAttribute(
    'target',
    '_blank',
  );
});

test('an empty sanitized URL cannot open the current chat in a new tab', () => {
  renderMarkdown('[empty]()', [task]);
  expect(screen.queryByRole('link', { name: 'empty' })).not.toBeInTheDocument();
  expect(screen.getByText('empty').closest('a')).toBeNull();
});
