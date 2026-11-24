import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OGDialog as Dialog, OGDialogContent as DialogContent } from '@librechat/client';
import SearchSourcePreview from '../Input/Composer/SearchSourcePreview';
import { WorkSelectionProvider, useWorkSelection } from './context';
import WorkSelectionResults from './Results';
import WorkSelectionTray from './Tray';

const mockUseLeafWorkTask = jest.fn();
const mockUseWorkOrderDetail = jest.fn();
const mockUseSystemTask = jest.fn();
jest.mock('~/data-provider/Leaf/system', () => ({
  useLeafSystemWorkTask: (...args: unknown[]) => mockUseSystemTask(...args),
}));

jest.mock('~/data-provider/Leaf/work', () => ({
  useLeafWorkTask: (...args: unknown[]) => mockUseLeafWorkTask(...args),
}));
jest.mock('~/data-provider/Leaf/workorders', () => ({
  useWorkOrderDetail: (...args: unknown[]) => mockUseWorkOrderDetail(...args),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => false }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { id: 'account-1' } }) }));
jest.mock('~/components/Leaf/FeatureAccess', () => ({ useFeatureAccess: () => false }));
jest.mock('~/components/Leaf/TaskDetail', () => ({
  __esModule: true,
  default: ({ task }: { task: { name: string } }) => <p>{task.name}</p>,
}));
jest.mock('~/components/Leaf/TaskEditor', () => ({
  __esModule: true,
  default: ({
    task,
    subtaskId,
    autoOpen,
    floating,
    readOnly,
    onClose,
    onDirtyChange,
  }: {
    task: { task_id: number };
    subtaskId?: number;
    autoOpen?: boolean;
    floating?: boolean;
    readOnly?: boolean;
    onClose?: () => void;
    onDirtyChange?: (dirty: boolean) => void;
  }) => (
    <div
      data-testid="selected-work-editor"
      data-task-id={task.task_id}
      data-subtask-id={subtaskId}
      data-auto-open={String(autoOpen)}
      data-floating={String(floating)}
      data-read-only={String(readOnly)}
    >
      <button type="button" data-testid="mark-editor-dirty" onClick={() => onDirtyChange?.(true)} />
      <button type="button" data-testid="close-floating-editor" onClick={onClose} />
    </div>
  ),
}));
jest.mock('~/components/Leaf/WorkOrders', () => ({
  WorkOrderForm: ({ order, readOnly }: { order: { id: number }; readOnly?: boolean }) => (
    <div
      data-testid="selected-work-order-editor"
      data-order-id={order.id}
      data-read-only={String(readOnly)}
    />
  ),
}));

function SelectedReferencesProbe() {
  const selection = useWorkSelection();
  return (
    <output data-testid="selected-references">{JSON.stringify(selection?.references ?? [])}</output>
  );
}

beforeEach(() => {
  mockUseSystemTask.mockReset();
  mockUseSystemTask.mockReturnValue({ isLoading: false, isError: false });
  mockUseLeafWorkTask.mockReset();
  mockUseLeafWorkTask.mockReturnValue({ isLoading: false, isError: false, isSuccess: false });
  mockUseWorkOrderDetail.mockReset();
  mockUseWorkOrderDetail.mockReturnValue({ isLoading: false, isError: false });
});

const existingSearchTask = {
  kind: 'task' as const,
  groupId: '764',
  id: 2124,
  sourceId: 'system:task:2124',
  label: 'Shared task',
};

test('previews a shared search result with the shared detail reader', () => {
  mockUseSystemTask.mockReturnValue({
    isLoading: false,
    isError: false,
    data: { task_id: 2124, name: 'Shared task details' },
  });
  render(
    <Dialog open={true}>
      <DialogContent>
        <SearchSourcePreview
          reference={existingSearchTask}
          onClose={jest.fn()}
          onOpenSource={jest.fn()}
        />
      </DialogContent>
    </Dialog>,
  );
  expect(screen.getByText('Shared task details')).toBeInTheDocument();
  expect(mockUseSystemTask).toHaveBeenCalledWith('account-1', '764', 2124);
  expect(mockUseLeafWorkTask).toHaveBeenCalledWith('account-1', undefined, 2124);
});

test('opens a task already attached by search even if its draft has no explicit scope', () => {
  mockUseSystemTask.mockReturnValue({ isLoading: false, isError: false, data: { task_id: 2124 } });
  function AttachTask() {
    const selection = useWorkSelection();
    return (
      <button
        type="button"
        aria-label={existingSearchTask.label}
        onClick={() => selection?.toggle(existingSearchTask)}
      />
    );
  }
  render(
    <WorkSelectionProvider accountId="account-1">
      <AttachTask />
      <WorkSelectionTray />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: existingSearchTask.label }));
  fireEvent.click(screen.getByRole('button', { name: /com_ui_leaf_task_view.*Shared task/ }));
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-task-id', '2124');
  expect(mockUseSystemTask).toHaveBeenLastCalledWith('account-1', '764', 2124);
  expect(mockUseLeafWorkTask).toHaveBeenLastCalledWith('account-1', undefined, 2124);
});

test('routes verified system references to the shared reader, never the account capture reader', () => {
  mockUseSystemTask.mockReturnValue({ isLoading: false, isError: false, data: { task_id: 2124 } });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults
          name="leaf_query_local_work_sql"
          output={JSON.stringify({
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
          })}
        />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_subtask #9512: Contact contractor',
    }),
  );
  expect(mockUseSystemTask).toHaveBeenLastCalledWith('account-1', '764', 2124);
  expect(mockUseLeafWorkTask).toHaveBeenLastCalledWith('account-1', undefined, 2124);
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-subtask-id', '9512');
});

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

const output = JSON.stringify({
  success: true,
  data: {
    tasks: [
      {
        capture_id: 'capture-2032',
        group_id: '764',
        task_id: 2032,
        name: 'Work Permit Application - A-4-2',
      },
    ],
  },
});

test('read failure expires outside the composer without removing selected work, and can reopen', () => {
  jest.useFakeTimers();
  try {
    const refetch = jest.fn();
    mockUseLeafWorkTask.mockReturnValue({ isLoading: false, isError: true, refetch });
    const view = render(
      <MemoryRouter>
        <WorkSelectionProvider accountId="account-1">
          <WorkSelectionResults name="leaf_search_captured_tasks" output={output} />
          <WorkSelectionTray />
        </WorkSelectionProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }));
    const opener = screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2032: Work Permit Application - A-4-2',
    });
    fireEvent.click(opener);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_work_error');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(10_000));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }),
    ).toBeChecked();
    fireEvent.click(opener);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    view.unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('selects a captured Task and shows a removable reference beside the composer', () => {
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults name="leaf_search_captured_tasks" output={output} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }));
  expect(screen.getByRole('link', { name: 'com_ui_details' })).toHaveAttribute(
    'href',
    '/tasks/764/2032',
  );
  expect(screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /com_ui_leaf_remove_reference/ }));
  expect(screen.queryByRole('group', { name: 'com_ui_leaf_selected_work_references' })).toBeNull();
});

test('opens the exact selected Task editor from the chat reference tray', () => {
  mockUseLeafWorkTask.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: true,
    data: { task_id: 2032 },
  });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults name="leaf_search_captured_tasks" output={output} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }));
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2032: Work Permit Application - A-4-2',
    }),
  );
  expect(mockUseLeafWorkTask).toHaveBeenLastCalledWith('account-1', '764', 2032);
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-task-id', '2032');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-auto-open', 'true');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-floating', 'true');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-read-only', 'true');
  fireEvent.click(screen.getByTestId('close-floating-editor'));
  expect(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2032: Work Permit Application - A-4-2',
    }),
  ).toBeInTheDocument();
});

test('opens a source-verified Task directly from its chat result label', () => {
  mockUseLeafWorkTask.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: true,
    data: { task_id: 2032 },
  });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults name="leaf_search_captured_tasks" output={output} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2032: Work Permit Application - A-4-2',
    }),
  );
  expect(mockUseLeafWorkTask).toHaveBeenLastCalledWith('account-1', '764', 2032);
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-floating', 'true');
  expect(
    screen.queryByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }),
  ).not.toBeChecked();
  fireEvent.click(screen.getByTestId('close-floating-editor'));
  expect(screen.queryByTestId('selected-work-editor')).not.toBeInTheDocument();
});

test('keeps a dirty editor open when another source result is selected', () => {
  mockUseLeafWorkTask.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: true,
    data: { task_id: 2032 },
  });
  const twoTasks = JSON.stringify({
    success: true,
    data: {
      tasks: [
        {
          capture_id: 'capture-2032',
          group_id: '764',
          task_id: 2032,
          name: 'First task',
        },
        {
          capture_id: 'capture-2033',
          group_id: '764',
          task_id: 2033,
          name: 'Second task',
        },
      ],
    },
  });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults name="leaf_search_captured_tasks" output={twoTasks} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2032: First task',
    }),
  );
  fireEvent.click(screen.getByTestId('mark-editor-dirty'));
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_task #2033: Second task',
    }),
  );
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-task-id', '2032');
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_work_editor_switch_blocked');
});

test('opens the parent Task and exact Subtask editor from the chat reference tray', () => {
  mockUseLeafWorkTask.mockReturnValue({
    isLoading: false,
    isError: false,
    isSuccess: true,
    data: { task_id: 2032 },
  });
  const taskWithSubtask = JSON.stringify({
    success: true,
    data: {
      tasks: [
        {
          capture_id: 'capture-2032',
          group_id: '764',
          task_id: 2032,
          name: 'Work Permit Application - A-4-2',
          subtasks: [{ subtask_id: 23, payload: { action: 'Review application' } }],
        },
      ],
    },
  });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults name="leaf_search_captured_tasks" output={taskWithSubtask} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_subtask #23: Review application',
    }),
  );
  expect(mockUseLeafWorkTask).toHaveBeenLastCalledWith('account-1', '764', 2032);
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-task-id', '2032');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-subtask-id', '23');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-auto-open', 'true');
  expect(screen.getByTestId('selected-work-editor')).toHaveAttribute('data-floating', 'true');
});

test('opens the selected Work Order in the shared chat interaction panel', async () => {
  mockUseWorkOrderDetail.mockReturnValue({
    isLoading: false,
    isError: false,
    data: { order: { id: 1110 } },
  });
  render(
    <MemoryRouter>
      <WorkSelectionProvider accountId="account-1">
        <WorkSelectionResults
          name="leaf_query_local_work_sql"
          output={JSON.stringify({
            success: true,
            data: {
              scope: 'authorized_group_system_captures',
              groupId: '764',
              rows: [{ leaf_ref_kind: 'work_order', leaf_ref_id: 1110 }],
              selectableReferences: [
                {
                  kind: 'work_order',
                  groupId: '764',
                  id: 1110,
                  sourceId: 'system:work_order:1110',
                  label: 'Inspection at A-4-2',
                },
              ],
            },
          })}
        />
        <button type="button" data-testid="composer-stays-available" onClick={() => undefined} />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_view com_ui_leaf_work_type_work_order #1110: Inspection at A-4-2',
    }),
  );
  expect(mockUseWorkOrderDetail).toHaveBeenLastCalledWith('account-1', '764', 1110);
  expect(await screen.findByTestId('selected-work-order-editor')).toHaveAttribute(
    'data-order-id',
    '1110',
  );
  expect(screen.getByTestId('selected-work-order-editor')).toHaveAttribute(
    'data-read-only',
    'true',
  );
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false');
  fireEvent.click(screen.getByTestId('composer-stays-available'));
  expect(screen.getByTestId('composer-stays-available')).toBeInTheDocument();
});

test('renders a repeated source reference only once', () => {
  const duplicateOutput = JSON.stringify({
    success: true,
    data: {
      tasks: [
        {
          capture_id: 'capture-2032',
          group_id: '764',
          task_id: 2032,
          name: 'Work Permit Application - A-4-2',
        },
        {
          capture_id: 'capture-2032',
          group_id: '764',
          task_id: 2032,
          name: 'Work Permit Application - A-4-2',
        },
      ],
    },
  });

  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults name="leaf_search_captured_tasks" output={duplicateOutput} />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );

  expect(
    screen.getAllByRole('checkbox', { name: 'com_ui_leaf_work_type_task #2032' }),
  ).toHaveLength(1);
});

test('omits a repeated identity when its source metadata conflicts', () => {
  const conflictingOutput = JSON.stringify({
    success: true,
    data: {
      tasks: [
        {
          capture_id: 'capture-2032',
          group_id: '764',
          task_id: 2032,
          name: 'Work Permit Application - A-4-2',
        },
        {
          capture_id: 'different-capture',
          group_id: '764',
          task_id: 2032,
          name: 'Different task title',
        },
      ],
    },
  });

  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults name="leaf_search_captured_tasks" output={conflictingOutput} />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );

  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

test('offers a verified SQL result as a selectable composer label', () => {
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults
          name="leaf_query_local_work_sql"
          output={JSON.stringify({
            success: true,
            data: {
              scope: 'authorized_group_system_captures',
              groupId: '764',
              rows: [{ leaf_ref_kind: 'work_order', leaf_ref_id: 1110 }],
              selectableReferences: [
                {
                  kind: 'work_order',
                  groupId: '764',
                  id: 1110,
                  sourceId: 'system:work_order:1110',
                  label: 'Site inspection at Unit A-4-2',
                },
              ],
            },
          })}
        />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_work_order #1110' }));
  expect(
    screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).toHaveTextContent('com_ui_leaf_work_type_work_order #1110');
  expect(screen.getByText(/Site inspection at Unit A-4-2/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'com_ui_details' })).toHaveAttribute(
    'href',
    '/work-orders/764/1110',
  );
});

test('does not render selection controls for a failed tool result', () => {
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults name="leaf_search_captured_tasks" output='{"success":false}' />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
});

test('selects an exact WhatsApp chat without mistaking it for send approval', () => {
  const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';
  const chatId = '60123456789@s.whatsapp.net';
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults
          name="leaf_personal_whatsapp_chats"
          output={JSON.stringify({
            success: true,
            data: { accountId, page: { items: [{ id: chatId, title: 'Resident A-4-2' }] } },
          })}
        />
        <WorkSelectionTray />
        <SelectedReferencesProbe />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('checkbox', { name: `Resident A-4-2, account ${accountId}, chat ${chatId}` }),
  );
  expect(
    screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).toHaveTextContent('Resident A-4-2');
  expect(screen.getByTestId('selected-references')).toHaveTextContent(accountId);
  expect(screen.getByTestId('selected-references')).toHaveTextContent(chatId);
  expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
});

test('limits WhatsApp recipient selection to 20 and explains the limit', () => {
  const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';
  const chats = Array.from({ length: 21 }, (_, index) => ({
    id: `chat-${index + 1}@s.whatsapp.net`,
    title: `Resident ${index + 1}`,
  }));
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults
          name="leaf_personal_whatsapp_chats"
          output={JSON.stringify({ success: true, data: { accountId, page: { items: chats } } })}
        />
        <WorkSelectionTray />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );

  for (const chat of chats.slice(0, 20)) {
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: `${chat.title}, account ${accountId}, chat ${chat.id}`,
      }),
    );
  }

  expect(
    screen.getByRole('checkbox', {
      name: `Resident 21, account ${accountId}, chat ${chats[20].id}`,
    }),
  ).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_whatsapp_recipient_limit');
});

test('shows a separate source detail disclosure for an exact resident identity', () => {
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults
          name="leaf_find_house_members"
          output={JSON.stringify({
            success: true,
            data: {
              sourceTool: 'find_house_members',
              groupId: '764',
              houseId: '160016',
              completeness: 'bounded_source_response',
              content: [
                'ID: 17 | id_house: 160016 | Name: Resident A | Phone: +60 12-345 6789 | Owner: 1 | Tenant: 0',
              ],
            },
          })}
        />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('checkbox', { name: 'com_ui_leaf_work_type_resident #17' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('link', {
      name: 'com_ui_contacts_community_phone: +60123456789',
    }),
  ).toHaveAttribute('href', 'tel:+60123456789');
  fireEvent.click(screen.getByText('com_ui_contacts_source_details'));
  expect(screen.getByText('com_ui_leaf_house_id')).toBeInTheDocument();
});

test('adds a source-verified PMS contact by clicking its name', () => {
  render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <WorkSelectionResults
          name="leaf_get_group_users"
          output={JSON.stringify({
            success: true,
            data: {
              sourceTool: 'get_users_by_group',
              groupId: '764',
              completeness: 'bounded_source_response',
              content: [
                JSON.stringify([
                  {
                    id_user: 162088,
                    legalname: 'Chan Ee Lin',
                    phonenumber: '+60 16-415 4938',
                    email: 'chan@example.test',
                  },
                ]),
              ],
            },
          })}
        />
        <WorkSelectionTray />
        <SelectedReferencesProbe />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );

  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_leaf_add_reference_to_chat: com_ui_leaf_work_type_group_user #162088: Chan Ee Lin',
    }),
  );
  expect(
    screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).toHaveTextContent('Chan Ee Lin');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('"kind":"group_user"');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('"id":162088');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('"groupId":"764"');
  expect(
    screen.getByRole('link', {
      name: 'com_ui_contacts_community_phone: +60164154938',
    }),
  ).toHaveAttribute('href', 'tel:+60164154938');
  expect(
    screen.getByRole('link', {
      name: 'com_ui_contacts_community_email: chan@example.test',
    }),
  ).toHaveAttribute('href', 'mailto:chan@example.test');
});
