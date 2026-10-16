import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkSelectionProvider, useWorkSelection } from './context';
import { withSelectedReferences, referencesFromTool } from './work';

const task = {
  capture_id: 'capture-2032',
  group_id: '764',
  task_id: 2032,
  name: 'Work Permit Application - A-4-2',
};

test('selects only server-verified references from local SQL output', () => {
  const output = JSON.stringify({
    success: true,
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      rows: [{ leaf_ref_kind: 'task', leaf_ref_id: 2032 }],
      selectableReferences: [
        {
          kind: 'task',
          groupId: '764',
          id: 2032,
          sourceId: 'system:task:2032',
          label: 'Work Permit Application - A-4-2',
        },
      ],
    },
  });
  expect(referencesFromTool('leaf_query_local_work_sql', output)).toMatchObject([
    { kind: 'task', groupId: '764', id: 2032 },
  ]);
  expect(
    referencesFromTool(
      'leaf_query_local_work_sql',
      output.replace('"groupId":"764","id":2032', '"groupId":"765","id":2032'),
    ),
  ).toEqual([]);
  expect(
    referencesFromTool(
      'leaf_query_local_work_sql',
      JSON.stringify({
        success: true,
        data: {
          scope: 'authorized_group_system_captures',
          groupId: '764',
          rows: [{ leaf_ref_kind: 'task', leaf_ref_id: 2032 }],
        },
      }),
    ),
  ).toEqual([]);
});

test('extracts only source-backed captured work from the intended tool', () => {
  const output = JSON.stringify({
    success: true,
    operation: 'search_captured_tasks',
    data: { tasks: [task] },
  });
  expect(referencesFromTool('leaf_search_captured_tasks', output)).toEqual([
    {
      kind: 'task',
      groupId: '764',
      id: 2032,
      sourceId: 'capture-2032',
      label: 'Work Permit Application - A-4-2',
    },
  ]);
  expect(referencesFromTool('untrusted_tool', output)).toEqual([]);
  expect(referencesFromTool('leaf_search_captured_tasks', '{bad')).toEqual([]);
  expect(
    referencesFromTool(
      'leaf_search_captured_tasks',
      JSON.stringify({ success: false, data: { tasks: [task] } }),
    ),
  ).toEqual([]);
  expect(
    referencesFromTool(
      'leaf_search_captured_tasks',
      JSON.stringify({ success: true, data: { tasks: [{ ...task, capture_id: '' }] } }),
    ),
  ).toEqual([]);
});

test('does not turn a reference-only work order into a selectable captured detail', () => {
  expect(
    referencesFromTool(
      'leaf_get_captured_work_order',
      JSON.stringify({
        success: true,
        data: { availability: 'reference_only', groupId: '764', workOrderId: 1110, snapshot: null },
      }),
    ),
  ).toEqual([]);
});

test('keeps an exact captured Subtask tied to its parent Task and Group', () => {
  const references = referencesFromTool(
    'leaf_get_captured_task',
    JSON.stringify({
      success: true,
      data: {
        ...task,
        subtasks: [{ subtask_id: 9344, work_order_id: 1142, payload: { action: 'Inspect site' } }],
      },
    }),
  );
  expect(references[1]).toMatchObject({
    kind: 'subtask',
    groupId: '764',
    taskId: 2032,
    id: 9344,
    label: 'Inspect site',
  });
  expect(withSelectedReferences('Explain this', [references[1]])).toContain(
    'Group 764, Task #2032, Subtask #9344',
  );
});

test('appends explicit IDs without replacing the human instruction', () => {
  const reference = referencesFromTool(
    'leaf_get_captured_task',
    JSON.stringify({ success: true, data: task }),
  );
  expect(withSelectedReferences('Draft a reply', reference)).toBe(
    'Draft a reply\n\nSelected source references:\n- Group 764, Task #2032',
  );
  expect(withSelectedReferences('', reference)).toBe('');
});

test('selects only typed WhatsApp chat identities from the owner-scoped chat tool', () => {
  const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';
  const output = JSON.stringify({
    success: true,
    data: {
      accountId,
      page: { items: [{ id: '60123456789@s.whatsapp.net', title: 'Resident A-4-2' }] },
    },
  });
  const references = referencesFromTool('leaf_personal_whatsapp_chats', output);
  expect(references).toEqual([
    {
      kind: 'whatsapp_chat',
      accountId,
      chatId: '60123456789@s.whatsapp.net',
      label: 'Resident A-4-2',
    },
  ]);
  expect(withSelectedReferences('Prepare a draft only', references)).toContain(
    `Personal WhatsApp account ${accountId}, chat 60123456789@s.whatsapp.net`,
  );
  expect(referencesFromTool('untrusted_tool', output)).toEqual([]);
  expect(
    referencesFromTool('leaf_personal_whatsapp_chats', output.replace(accountId, 'bad')),
  ).toEqual([]);
});

test('selects source-scoped units without treating them as recipients', () => {
  const output = JSON.stringify({
    success: true,
    data: {
      sourceTool: 'find_houses',
      groupId: '764',
      completeness: 'bounded_source_response',
      content: ['ID: 160016 | Unit: A-4-2 | Address: Hillcrest | Status: active | id_group: 764'],
    },
  });
  const references = referencesFromTool('leaf_find_houses', output);
  expect(references).toEqual([
    {
      kind: 'unit',
      groupId: '764',
      id: 160016,
      sourceId: '160016',
      label: 'A-4-2',
    },
  ]);
  expect(withSelectedReferences('Find related work', references)).toContain(
    'Group 764, Unit A-4-2, House ID 160016',
  );
  expect(
    referencesFromTool('leaf_find_houses', output.replace('id_group: 764', 'id_group: 765')),
  ).toEqual([]);
  expect(
    referencesFromTool('leaf_find_houses', output.replace('find_houses', 'get_houses')),
  ).toEqual([]);
});

test('selects Group users as source identities, not verified residents or WhatsApp chats', () => {
  const output = JSON.stringify({
    success: true,
    data: {
      sourceTool: 'get_users_by_group',
      groupId: '764',
      completeness: 'bounded_source_response',
      content: [JSON.stringify([{ id_user: 42, legalname: 'Facility manager' }])],
    },
  });
  const references = referencesFromTool('leaf_get_group_users', output);
  expect(references).toEqual([
    {
      kind: 'group_user',
      groupId: '764',
      id: 42,
      sourceId: '42',
      label: 'Facility manager',
    },
  ]);
  expect(withSelectedReferences('Ask about this person', references)).toContain(
    'Group 764, Group user ID 42',
  );
  expect(
    referencesFromTool('leaf_get_group_users', output.replace('get_users_by_group', 'get_houses')),
  ).toEqual([]);
});

test('selects a resident by exact member and house IDs without inferring a WhatsApp chat', () => {
  const output = JSON.stringify({
    success: true,
    data: {
      sourceTool: 'find_house_members',
      groupId: '764',
      houseId: '160016',
      completeness: 'bounded_source_response',
      content: [
        'ID: 17 | id_house: 160016 | Name: Resident A | Phone: 60123456789 | Owner: 1 | Tenant: 0',
      ],
    },
  });
  const references = referencesFromTool('leaf_find_house_members', output);
  expect(references).toEqual([
    {
      kind: 'resident',
      groupId: '764',
      id: 17,
      houseId: 160016,
      sourceId: '17',
      label: 'Resident A',
    },
  ]);
  expect(withSelectedReferences('Find this person', references)).toContain(
    'Group 764, House ID 160016, Resident ID 17',
  );
  expect(withSelectedReferences('Find this person', references)).not.toContain('60123456789');
  expect(
    referencesFromTool(
      'leaf_find_house_members',
      output.replace('"houseId":"160016"', '"houseId":"999"'),
    ),
  ).toEqual([]);
  expect(
    referencesFromTool(
      'leaf_find_house_members',
      output.replace('find_house_members', 'get_house_members'),
    ),
  ).toEqual([]);
});

function SelectionProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  const first = referencesFromTool(
    'leaf_get_captured_task',
    JSON.stringify({ success: true, data: task }),
  )[0];
  const other = { ...first, groupId: '765', id: 2033 };
  const firstLabel = 'first';
  const otherLabel = 'other group';
  return (
    <>
      <button onClick={() => selection.toggle(first)}>{firstLabel}</button>
      <button onClick={() => selection.toggle(other)}>{otherLabel}</button>
      <button
        onClick={() => {
          selection.toggle(first);
          selection.toggle(other);
        }}
      >
        {'select both groups in one event'}
      </button>
      <output>
        {selection.references
          .map((item) => (item.kind === 'whatsapp_chat' ? item.chatId : item.id))
          .join(',')}
      </output>
    </>
  );
}

test('does not mix Group scopes and resets when the conversation key changes', () => {
  const view = render(
    <WorkSelectionProvider key="conversation-a">
      <SelectionProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('first'));
  fireEvent.click(screen.getByText('other group'));
  expect(screen.getByRole('status')).toHaveTextContent('2032');
  view.rerender(
    <WorkSelectionProvider key="conversation-b">
      <SelectionProbe />
    </WorkSelectionProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('keeps Group scope isolated when multiple selections are batched', () => {
  render(
    <WorkSelectionProvider>
      <SelectionProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select both groups in one event'));
  expect(screen.getByRole('status')).toHaveTextContent('2032');
  expect(screen.getByRole('status')).not.toHaveTextContent('2033');
});

function AccountSelectionProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  const first = {
    kind: 'whatsapp_chat' as const,
    accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
    chatId: 'one@s.whatsapp.net',
    label: 'One',
  };
  return (
    <>
      <button onClick={() => selection.toggle(first)}>{'first account'}</button>
      <button
        onClick={() =>
          selection.toggle({
            ...first,
            accountId: '2f5036fd-0e12-4d36-8dce-8ef9a761e299',
            chatId: 'two@s.whatsapp.net',
          })
        }
      >
        {'second account'}
      </button>
      <button
        onClick={() => {
          selection.toggle(first);
          selection.toggle({
            ...first,
            accountId: '2f5036fd-0e12-4d36-8dce-8ef9a761e299',
            chatId: 'two@s.whatsapp.net',
          });
        }}
      >
        {'select both accounts in one event'}
      </button>
      <output>
        {selection.references
          .map((item) => (item.kind === 'whatsapp_chat' ? item.chatId : item.id))
          .join(',')}
      </output>
    </>
  );
}

test('does not silently mix WhatsApp accounts in one selection', () => {
  render(
    <WorkSelectionProvider>
      <AccountSelectionProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('first account'));
  fireEvent.click(screen.getByText('second account'));
  expect(screen.getByRole('status')).toHaveTextContent('one@s.whatsapp.net');
  expect(screen.getByRole('status')).not.toHaveTextContent('two@s.whatsapp.net');
});

test('keeps WhatsApp account scope isolated when multiple selections are batched', () => {
  render(
    <WorkSelectionProvider>
      <AccountSelectionProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select both accounts in one event'));
  expect(screen.getByRole('status')).toHaveTextContent('one@s.whatsapp.net');
  expect(screen.getByRole('status')).not.toHaveTextContent('two@s.whatsapp.net');
});

function SelectionLimitProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  const firstReference = {
    kind: 'task' as const,
    groupId: '764',
    id: 1,
    sourceId: 'capture-1',
    label: 'Task 1',
  };
  return (
    <>
      <button
        onClick={() => {
          const id = selection.references.length + 1;
          selection.toggle({
            kind: 'task',
            groupId: '764',
            id,
            sourceId: `capture-${id}`,
            label: `Task ${id}`,
          });
        }}
      >
        {'add next reference'}
      </button>
      <button onClick={() => selection.toggle(firstReference)}>{'toggle first reference'}</button>
      <output data-testid="selection-count">{selection.references.length}</output>
    </>
  );
}

test('caps central selection state at 100 without changing duplicate toggling', () => {
  render(
    <WorkSelectionProvider>
      <SelectionLimitProbe />
    </WorkSelectionProvider>,
  );
  const addNext = screen.getByRole('button', { name: 'add next reference' });

  for (let count = 0; count < 99; count++) fireEvent.click(addNext);
  expect(screen.getByTestId('selection-count')).toHaveTextContent('99');

  fireEvent.click(addNext);
  expect(screen.getByTestId('selection-count')).toHaveTextContent('100');

  fireEvent.click(addNext);
  expect(screen.getByTestId('selection-count')).toHaveTextContent('100');

  fireEvent.click(screen.getByRole('button', { name: 'toggle first reference' }));
  expect(screen.getByTestId('selection-count')).toHaveTextContent('99');
});

function WhatsAppSelectionLimitProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  return (
    <>
      <button
        onClick={() => {
          const count = selection.references.filter((item) => item.kind === 'whatsapp_chat').length;
          selection.toggle({
            kind: 'whatsapp_chat',
            accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
            chatId: `chat-${count + 1}@s.whatsapp.net`,
            label: `Chat ${count + 1}`,
          });
        }}
      >
        {'add chat'}
      </button>
      <output data-testid="whatsapp-selection-count">
        {selection.references.filter((item) => item.kind === 'whatsapp_chat').length}
      </output>
    </>
  );
}

test('enforces the WhatsApp recipient limit in central selection state', () => {
  render(
    <WorkSelectionProvider>
      <WhatsAppSelectionLimitProbe />
    </WorkSelectionProvider>,
  );
  const addChat = screen.getByRole('button', { name: 'add chat' });
  for (let count = 0; count < 21; count++) fireEvent.click(addChat);
  expect(screen.getByTestId('whatsapp-selection-count')).toHaveTextContent('20');
});

function DraftProbe() {
  const selection = useWorkSelection();
  if (!selection) return null;
  return (
    <>
      <button
        onClick={() =>
          selection.prepareReplyFromAssistant('answer-1', 'prompt-1', 'Suggested response')
        }
      >
        {'prepare'}
      </button>
      <button
        onClick={() =>
          selection.toggle({
            kind: 'whatsapp_chat',
            accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
            chatId: 'one@s.whatsapp.net',
            label: 'One',
          })
        }
      >
        {'select chat'}
      </button>
      <button onClick={selection.dismissReplyDraft}>{'dismiss'}</button>
      <button onClick={() => selection.captureSubmittedSelection('prompt-1')}>{'capture'}</button>
      <button
        onClick={() =>
          selection.toggle({
            kind: 'task',
            groupId: '764',
            id: 2032,
            sourceId: 'capture-2032',
            label: 'Inspect pump',
          })
        }
      >
        {'add work'}
      </button>
      <output>{selection.replyDraft?.text ?? ''}</output>
      <span data-testid="selection-persistence-error">{String(selection.persistenceError)}</span>
    </>
  );
}

test('only stages assistant text as an editable draft after an exact chat is selected', () => {
  const chat = {
    kind: 'whatsapp_chat' as const,
    accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
    chatId: 'one@s.whatsapp.net',
    label: 'One',
  };
  render(
    <WorkSelectionProvider
      userId="draft-owner"
      messages={[
        {
          messageId: 'prompt-1',
          isCreatedByUser: true,
          text: withSelectedReferences('Draft a response', [chat]),
        } as never,
      ]}
    >
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
  fireEvent.click(screen.getByText('capture'));
  expect(
    window.sessionStorage.getItem(
      `leaf-submitted-selection-v1:${JSON.stringify(['draft-owner', 'prompt-1'])}`,
    ),
  ).toContain('one@s.whatsapp.net');
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('Suggested response');
  fireEvent.click(screen.getByText('dismiss'));
  expect(screen.getByRole('status')).toHaveTextContent('');
  fireEvent.click(screen.getByText('add work'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('submitted selection follows its parent ID across provider remount but not another owner', () => {
  const messages = [
    { messageId: 'prompt-1', isCreatedByUser: true, text: 'User-typed identity lines are ignored' },
  ] as never;
  const view = render(
    <WorkSelectionProvider key="new" userId="route-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('capture'));
  view.rerender(
    <WorkSelectionProvider key="saved" userId="route-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('Suggested response');
  view.rerender(
    <WorkSelectionProvider key="other" userId="another-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('restores a submitted selection from tab storage after a full page reload', () => {
  const chat = {
    kind: 'whatsapp_chat' as const,
    accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
    chatId: 'one@s.whatsapp.net',
    label: 'One',
  };
  window.sessionStorage.setItem(
    `leaf-submitted-selection-v1:${JSON.stringify(['reload-owner', 'prompt-1'])}`,
    JSON.stringify([chat]),
  );
  const messages = [{ messageId: 'prompt-1', isCreatedByUser: true }] as never;
  render(
    <WorkSelectionProvider userId="reload-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('Suggested response');
  fireEvent.click(screen.getByText('dismiss'));
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('rejects a stored selection that combines work references from different Groups', () => {
  const key = `leaf-submitted-selection-v1:${JSON.stringify(['stored-owner', 'prompt-1'])}`;
  window.sessionStorage.setItem(
    key,
    JSON.stringify([
      {
        kind: 'whatsapp_chat',
        accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
        chatId: 'one@s.whatsapp.net',
        label: 'One',
      },
      {
        kind: 'task',
        groupId: '764',
        id: 2032,
        sourceId: 'capture-2032',
        label: 'Group 764 task',
      },
      {
        kind: 'task',
        groupId: '765',
        id: 2033,
        sourceId: 'capture-2033',
        label: 'Group 765 task',
      },
    ]),
  );
  const messages = [{ messageId: 'prompt-1', isCreatedByUser: true }] as never;
  render(
    <WorkSelectionProvider userId="stored-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );

  fireEvent.click(screen.getByText('prepare'));

  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('rejects corrupt or another-owner stored selections', () => {
  const key = `leaf-submitted-selection-v1:${JSON.stringify(['stored-owner', 'prompt-1'])}`;
  window.sessionStorage.setItem(key, '{bad');
  const messages = [{ messageId: 'prompt-1', isCreatedByUser: true }] as never;
  const view = render(
    <WorkSelectionProvider userId="stored-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
  view.rerender(
    <WorkSelectionProvider key="different-owner" userId="other-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('');
});

test('reports when the submitted selection could not be saved for reload', () => {
  const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('STORAGE_DENIED');
  });
  try {
    render(
      <WorkSelectionProvider userId="storage-denied-owner" messages={[]}>
        <DraftProbe />
      </WorkSelectionProvider>,
    );
    fireEvent.click(screen.getByText('select chat'));
    fireEvent.click(screen.getByText('capture'));
    expect(screen.getByTestId('selection-persistence-error')).toHaveTextContent('true');
  } finally {
    write.mockRestore();
  }
});
