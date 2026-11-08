import { MemoryRouter } from 'react-router-dom';
import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { LeafWorkTask, TMessage } from 'librechat-data-provider';
import type { DraftTarget } from './draft';
import { WorkSelectionProvider } from '~/components/Chat/Selection/context';
import { beginLeafSession } from '~/data-provider/Leaf/session';
import { workDraftMessage } from '../../../test/workDraft';
import TaskEditor from './TaskEditor';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

const task: LeafWorkTask = {
  capture_id: 'editor-fixture',
  group_id: '764',
  task_id: 2032,
  name: 'Work permit',
  status: 'pending',
  house_id: null,
  complaint_id: null,
  task_payload: { name: 'Work permit', description: 'Inspect the permit', status: 'pending' },
  source_payload: null,
  source_tool: 'get_ai_task_details',
  source_read_at: '2026-10-24T00:00:00Z',
  captured_at: '2026-10-24T00:00:01Z',
  completeness: 'bounded_exact_id',
  subtask_count: 1,
  subtasks_may_be_truncated: false,
  subtasks: [
    {
      subtask_id: 9275,
      work_order_id: null,
      source_order: 0,
      payload: { action: 'Verify contractor', status: 'completed' },
    },
  ],
};

function editor(
  props: Partial<React.ComponentProps<typeof TaskEditor>> = {},
  messages: TMessage[] = [],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  return render(<TaskEditor task={task} accountId="editor-owner" autoOpen floating {...props} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WorkSelectionProvider messages={messages} draftMessageId={messages.at(-1)?.messageId}>
            {children}
          </WorkSelectionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => beginLeafSession('editor-owner'));
afterEach(() => {
  jest.restoreAllMocks();
  if (originalCreateObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: originalCreateObjectURL,
    });
  } else {
    delete (URL as unknown as Record<string, unknown>).createObjectURL;
  }
  if (originalRevokeObjectURL) {
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: originalRevokeObjectURL,
    });
  } else {
    delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
  }
});

test('opens a readable subtask view without inheriting its parent status and allows editing', () => {
  editor({ subtaskId: 9275, readOnly: true });
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false');
  expect(screen.getAllByText('Verify contractor')[0]).toBeVisible();
  expect(screen.getAllByText('completed')[0]).toBeVisible();
  expect(screen.queryByText('pending')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(
    screen.getByText('com_ui_leaf_tasks_more_source_fields').closest('details'),
  ).not.toHaveAttribute('open');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
  expect(screen.getByLabelText('com_ui_leaf_task_action')).toHaveValue('Verify contractor');
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
});

test('submits only the changed Task field without clearing missing source fields', async () => {
  const update = jest.spyOn(dataService, 'updateLeafWorkTask').mockResolvedValue({
    submitted: true,
    sourceTool: 'update_ai_task',
    snapshotRefreshed: true,
  });
  editor();
  fireEvent.change(screen.getByLabelText('com_ui_leaf_tasks_column_status'), {
    target: { value: 'completed' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('764', 2032, { status: 'completed' }));
  expect(await screen.findByRole('status')).toHaveTextContent('com_ui_leaf_task_update_success');
});

test.each([undefined, 9275])(
  'keeps AI Remark / Comment visible as an unsubmitted draft for target %s',
  async (subtaskId) => {
    const updateTask = jest.spyOn(dataService, 'updateLeafWorkTask').mockResolvedValue({
      submitted: true,
      sourceTool: 'update_ai_task',
      snapshotRefreshed: true,
    });
    const updateSubtask = jest.spyOn(dataService, 'updateLeafWorkSubtask').mockResolvedValue({
      submitted: true,
      sourceTool: 'update_ai_subtask',
      snapshotRefreshed: true,
    });
    const target: DraftTarget =
      subtaskId === undefined
        ? { kind: 'task', groupId: '764', id: 2032 }
        : { kind: 'subtask', groupId: '764', id: subtaskId, taskId: 2032 };
    editor({ ...(subtaskId === undefined ? {} : { subtaskId }) }, [
      workDraftMessage(target, { comment: 'Inspected the site; evidence is ready.' }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
    expect(screen.getByLabelText('com_ui_wo_comment')).toHaveValue(
      'Inspected the site; evidence is ready.',
    );
    expect(screen.getByText('com_ui_leaf_task_remark_draft_only')).toBeVisible();
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    expect(updateTask).not.toHaveBeenCalled();
    expect(updateSubtask).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('com_ui_leaf_tasks_column_status'), {
      target: { value: 'completed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    if (subtaskId === undefined) {
      await waitFor(() =>
        expect(updateTask).toHaveBeenCalledWith('764', 2032, { status: 'completed' }),
      );
    } else {
      await waitFor(() =>
        expect(updateSubtask).toHaveBeenCalledWith('764', 2032, 9275, { status: 'completed' }),
      );
    }
    expect(screen.getByLabelText('com_ui_wo_comment')).toHaveValue(
      'Inspected the site; evidence is ready.',
    );
    expect(screen.getByText('com_ui_leaf_task_remark_draft_only')).toBeVisible();
  },
);

test('offers multi-photo and mobile camera evidence drafts without submitting them to PMS', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((file: File) => `blob:${file.name}`),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  const update = jest.spyOn(dataService, 'updateLeafWorkTask').mockResolvedValue({
    submitted: true,
    sourceTool: 'update_ai_task',
    snapshotRefreshed: true,
  });
  editor({ subtaskId: 9275 });

  const picker = screen.getByLabelText('com_ui_leaf_task_choose_photos');
  expect(picker).toHaveAttribute('multiple');
  const camera = screen.getByLabelText('com_ui_leaf_task_take_photo');
  expect(camera).toHaveAttribute('capture', 'environment');

  fireEvent.change(picker, {
    target: {
      files: [
        new File(['one'], 'before.jpg', { type: 'image/jpeg' }),
        new File(['two'], 'after.jpg', { type: 'image/jpeg' }),
      ],
    },
  });
  expect(await screen.findByAltText('before.jpg')).toBeVisible();
  expect(screen.getByAltText('after.jpg')).toBeVisible();
  expect(screen.getByText('com_ui_leaf_task_evidence_draft_only')).toBeVisible();
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
  expect(update).not.toHaveBeenCalled();
});

test('rejects unsupported and oversized evidence photos while keeping valid photos', async () => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((file: File) => `blob:${file.name}`),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  editor({ subtaskId: 9275 });

  const oversized = new File(['small fixture'], 'large.png', { type: 'image/png' });
  Object.defineProperty(oversized, 'size', { configurable: true, value: 15 * 1024 * 1024 + 1 });
  const picker = screen.getByLabelText('com_ui_leaf_task_choose_photos');
  expect(picker).toHaveAttribute('accept', 'image/jpeg,image/png,.jpg,.jpeg,.png');
  fireEvent.change(picker, {
    target: {
      files: [
        new File(['valid'], 'valid.jpg', { type: 'image/jpeg' }),
        new File(['invalid'], 'unsupported.gif', { type: 'image/gif' }),
        oversized,
      ],
    },
  });

  expect(await screen.findByAltText('valid.jpg')).toBeVisible();
  expect(screen.queryByAltText('unsupported.gif')).not.toBeInTheDocument();
  expect(screen.queryByAltText('large.png')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_task_photo_invalid');
});

test('shows a subtask priority without inheriting its parent task priority', () => {
  editor({
    readOnly: true,
    subtaskId: 9275,
    task: {
      ...task,
      task_payload: { ...task.task_payload, priority: 'high' },
      subtasks: [
        {
          ...task.subtasks[0],
          payload: { ...task.subtasks[0].payload, priority: 'low' },
        },
      ],
    },
  });
  expect(screen.getAllByText('low')[0]).toBeVisible();
  expect(screen.queryByText('high')).not.toBeInTheDocument();
});

test.each([undefined, 9275])('does not invent a missing priority for target %s', (subtaskId) => {
  editor({ readOnly: true, subtaskId });
  expect(screen.queryByText('com_ui_leaf_tasks_column_priority')).not.toBeInTheDocument();
  expect(screen.queryByText('medium')).not.toBeInTheDocument();
});

test('keeps the draft after an API failure and reports failure instead of success', async () => {
  jest.spyOn(dataService, 'updateLeafWorkTask').mockRejectedValue({
    response: {
      data: {
        success: false,
        write_allowed: false,
        error_code: 'INVALID_TASK_UPDATE',
      },
    },
  });
  editor();
  fireEvent.change(screen.getByLabelText('com_ui_leaf_task_description'), {
    target: { value: 'Keep this draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_task_update_error');
  expect(screen.getByLabelText('com_ui_leaf_task_description')).toHaveValue('Keep this draft');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('blocks repeated submission after an unconfirmed write while preserving the local draft', async () => {
  const update = jest
    .spyOn(dataService, 'updateLeafWorkTask')
    .mockRejectedValue(new Error('synthetic timeout'));
  editor();
  fireEvent.change(screen.getByLabelText('com_ui_leaf_task_description'), {
    target: { value: 'Keep uncertain draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_task_update_unknown');
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(update).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('com_ui_leaf_task_description')).toHaveValue('Keep uncertain draft');
});

test('prevents duplicate submissions and preserves the exact parent and subtask identities', async () => {
  let complete: (() => void) | undefined;
  const update = jest.spyOn(dataService, 'updateLeafWorkSubtask').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () =>
          resolve({ submitted: true, sourceTool: 'update_ai_subtask', snapshotRefreshed: false });
      }),
  );
  editor({ subtaskId: 9275 });
  fireEvent.change(screen.getByLabelText('com_ui_leaf_task_action'), {
    target: { value: 'Contractor verified' },
  });
  const save = screen.getByRole('button', { name: 'com_ui_save' });
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledWith('764', 2032, 9275, { action: 'Contractor verified' });
  await act(async () => complete?.());
  expect(await screen.findByRole('status')).toHaveTextContent(
    'com_ui_leaf_task_update_refresh_pending',
  );
  expect(screen.getByLabelText('com_ui_leaf_task_action')).toHaveValue('Contractor verified');
});

test('does not offer a blank editor for a missing subtask', () => {
  editor({ subtaskId: 9999 });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_work_error');
  expect(screen.queryByRole('button', { name: 'com_ui_save' })).not.toBeInTheDocument();
});

test('refreshes untouched fields but preserves an unsaved draft for the same task', () => {
  const view = editor();
  const refreshed = {
    ...task,
    task_payload: { ...task.task_payload, description: 'Fresh source' },
  };
  view.rerender(<TaskEditor task={refreshed} accountId="editor-owner" autoOpen floating />);
  expect(screen.getByLabelText('com_ui_leaf_task_description')).toHaveValue('Fresh source');
  fireEvent.change(screen.getByLabelText('com_ui_leaf_task_description'), {
    target: { value: 'Unsaved draft' },
  });
  view.rerender(<TaskEditor task={task} accountId="editor-owner" autoOpen floating />);
  expect(screen.getByLabelText('com_ui_leaf_task_description')).toHaveValue('Unsaved draft');
});

test('never carries a dirty draft into another task identity', () => {
  const view = editor();
  fireEvent.change(screen.getByLabelText('com_ui_leaf_task_description'), {
    target: { value: 'First task draft' },
  });
  const second = { ...task, task_id: 2033, name: 'Second task' };
  view.rerender(<TaskEditor task={second} accountId="editor-owner" autoOpen floating />);
  expect(screen.getByLabelText('com_ui_leaf_task_name')).toHaveValue('Second task');
  expect(screen.getByLabelText('com_ui_leaf_task_description')).toHaveValue('Inspect the permit');
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
});

test.each(['task', 'subtask'] as const)(
  'reviews an AI %s proposal, fills the real form, and submits only after Save',
  async (kind) => {
    const target: DraftTarget =
      kind === 'task'
        ? { kind, groupId: '764', id: 2032 }
        : { kind, groupId: '764', id: 9275, taskId: 2032 };
    const fields =
      kind === 'task' ? { description: 'Contractor verified' } : { action: 'Contractor verified' };
    const messages: TMessage[] = [
      {
        messageId: 'request',
        conversationId: 'chat',
        parentMessageId: null,
        isCreatedByUser: true,
        text: 'Record verified contractor',
      },
      workDraftMessage(target, fields),
    ];
    const taskUpdate = jest.spyOn(dataService, 'updateLeafWorkTask').mockResolvedValue({
      submitted: true,
      sourceTool: 'update_ai_task',
      snapshotRefreshed: false,
    });
    const subtaskUpdate = jest.spyOn(dataService, 'updateLeafWorkSubtask').mockResolvedValue({
      submitted: true,
      sourceTool: 'update_ai_subtask',
      snapshotRefreshed: false,
    });
    editor({ subtaskId: kind === 'subtask' ? 9275 : undefined }, messages);
    expect(screen.getByText('Contractor verified')).toBeVisible();
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_draft_apply' }));
    expect(taskUpdate).not.toHaveBeenCalled();
    expect(subtaskUpdate).not.toHaveBeenCalled();
    expect(
      screen.getByLabelText(
        kind === 'task' ? 'com_ui_leaf_task_description' : 'com_ui_leaf_task_action',
      ),
    ).toHaveValue('Contractor verified');
    expect(
      screen.queryByRole('button', { name: 'com_ui_leaf_work_draft_apply' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    await waitFor(() =>
      kind === 'task'
        ? expect(taskUpdate).toHaveBeenCalledWith('764', 2032, fields)
        : expect(subtaskUpdate).toHaveBeenCalledWith('764', 2032, 9275, fields),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'com_ui_leaf_task_update_refresh_pending',
    );
  },
);
