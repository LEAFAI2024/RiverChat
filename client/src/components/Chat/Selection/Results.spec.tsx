import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkSelectionProvider } from './context';
import WorkSelectionResults from './Results';
import WorkSelectionTray from './Tray';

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
  fireEvent.click(screen.getByRole('checkbox', { name: 'Work Order #1110' }));
  expect(
    screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).toHaveTextContent('Work Order #1110');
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
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole('checkbox', { name: `Resident A-4-2, account ${accountId}, chat ${chatId}` }),
  );
  expect(
    screen.getByRole('group', { name: 'com_ui_leaf_selected_work_references' }),
  ).toHaveTextContent(accountId);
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
                'ID: 17 | id_house: 160016 | Name: Resident A | Phone: 6012 | Owner: 1 | Tenant: 0',
              ],
            },
          })}
        />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole('checkbox', { name: 'Resident #17' })).toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_contacts_source_details'));
  expect(screen.getByText('com_ui_leaf_house_id')).toBeInTheDocument();
});
