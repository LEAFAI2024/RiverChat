import React from 'react';
import ReactMarkdown from 'react-markdown';
import { fireEvent, render, screen } from '@testing-library/react';
import type { WorkReference } from '~/components/Chat/Selection/work';
import {
  InlineWorkReferencesProvider,
  transformInlineWorkReferenceUrl,
} from '~/components/Chat/Selection/inlineReferences';
import { useWorkSelection } from '~/components/Chat/Selection/context';
import { a as MarkdownAnchor } from '../MarkdownComponents';
import remarkWorkReferences from '../remarkWorkReferences';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const mockOpenForEditing = jest.fn();
const mockUseHasAccess = jest.mocked(useHasAccess);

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
  useCodeBlockContext: () => ({ getNextIndex: () => 0, resetCounter: jest.fn() }),
  useMediaContext: () => ({ attachmentsByName: new Map() }),
}));

jest.mock('~/utils', () => ({
  handleDoubleClick: jest.fn(),
  triggerDownload: jest.fn(),
  resolveInlineMedia: jest.fn(),
  toAbsoluteFilePath: jest.fn(),
}));

jest.mock('~/components/Chat/Selection/context', () => ({
  useWorkSelection: () => ({ openForEditing: mockOpenForEditing }),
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
      <ReactMarkdown
        remarkPlugins={[remarkWorkReferences]}
        urlTransform={(url) => transformInlineWorkReferenceUrl(url, references)}
        components={{ a: MarkdownAnchor }}
      >
        {content}
      </ReactMarkdown>
    </InlineWorkReferencesProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUseHasAccess.mockReturnValue(true);
});

test.each([
  [task, 'Task #17'],
  [{ ...task, kind: 'subtask' as const, id: 18 }, 'Subtask #18'],
  [{ ...task, kind: 'work_order' as const, id: 19 }, 'Work Order #19'],
])('renders a source-backed work ID as an editor button: %s', (reference, content) => {
  renderMarkdown(content, [reference]);

  const button = screen.getByRole('button');
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(reference);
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
    name: 'com_ui_edit com_ui_leaf_work_type_subtask #9458',
  });
  expect(button).toHaveTextContent('9458 · Step 1');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(mockOpenForEditing).toHaveBeenCalledWith(subtask);
});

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
  expect(mockOpenForEditing).not.toHaveBeenCalled();
});

test('does not enable the editor when the viewer lacks update permission', () => {
  mockUseHasAccess.mockReturnValue(false);
  renderMarkdown('Task #17', [task]);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(mockOpenForEditing).not.toHaveBeenCalled();
});

test('keeps ordinary safe URLs on react-markdown default handling', () => {
  const safe = 'https://example.test/path';
  const unsafe = 'javascript:alert(1)';
  expect(transformInlineWorkReferenceUrl(safe, [task])).toBe(safe);
  expect(transformInlineWorkReferenceUrl(unsafe, [task])).toBe('');
});
