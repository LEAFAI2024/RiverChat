import React from 'react';
import { ContentTypes } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import type { WorkReference } from './work';
import {
  appendSelectedReferenceLabels,
  withSelectedReferences,
  referencesFromTool,
  referencesFromAssistantMessage as assistantEvidence,
  referencesFromMessages as messageEvidence,
  mergeWorkReferences as mergeEvidence,
  selectableWorkReferences,
} from './work';
import { WorkSelectionProvider, useWorkSelection } from './context';
import { legacyWorkOutput } from 'test/workLegacy';

test('adds editable source names while keeping scoped IDs out of the draft', () => {
  const references = [
    { kind: 'whatsapp_chat', accountId: 'private-1', chatId: 'chat-2', label: '賴先生' },
    {
      kind: 'work_order',
      groupId: '764',
      id: 1201,
      sourceId: 'system:work_order:1201',
      label: 'Door repair',
    },
  ] as const;
  const draft = appendSelectedReferenceLabels('請比較', [...references]);
  expect(draft).toBe('請比較\n賴先生\nDoor repair');
  expect(appendSelectedReferenceLabels(draft, [...references])).toBe(draft);
  expect(withSelectedReferences(draft, [...references])).toContain(
    '- Personal WhatsApp account private-1, chat chat-2',
  );
  expect(withSelectedReferences(draft, [...references])).toContain('- Group 764, Work Order #1201');
});

const referencesFromAssistantMessage = (...args: Parameters<typeof assistantEvidence>) =>
  assistantEvidence(...args).references;
const referencesFromMessages = (...args: Parameters<typeof messageEvidence>) =>
  messageEvidence(...args).references;
const mergeWorkReferences = (...groups: WorkReference[][]) =>
  selectableWorkReferences(
    mergeEvidence(...groups.map((references) => ({ references, conflicts: [] }))),
  );

const task = {
  capture_id: 'capture-2032',
  group_id: '764',
  task_id: 2032,
  name: 'Work Permit Application - A-4-2',
};

const legacyReferences = JSON.stringify({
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
        label: 'Contact the contractor',
      },
    ],
  },
});

test('reads exact preview metadata on initial message load without viewport hydration', () => {
  const content = [
    {
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        id: 'call-preview',
        name: 'leaf_query_local_work_sql',
        output: '{clipped',
        outputTruncated: true,
        workReferenceOutput: legacyReferences,
      },
    },
  ] as TMessageContentParts[];
  expect(referencesFromAssistantMessage(false, false, content)).toMatchObject([
    { kind: 'subtask', groupId: '764', id: 9512, taskId: 2124 },
  ]);
  expect(referencesFromAssistantMessage(true, false, content)).toEqual([]);
  expect(referencesFromAssistantMessage(false, true, content)).toEqual([]);
});

test('preview metadata retains different entity kinds with the same ID and rejects corrupt metadata', () => {
  const metadata = JSON.stringify({
    success: true,
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      selectableReferences: [
        { kind: 'task', groupId: '764', id: 1253, sourceId: 'system:task:1253', label: 'Task' },
        {
          kind: 'work_order',
          groupId: '764',
          id: 1253,
          sourceId: 'system:work_order:1253',
          label: 'Work order',
        },
      ],
    },
  });
  const part = {
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      id: 'typed-preview',
      name: 'leaf_query_local_work_sql',
      output: legacyReferences,
      workReferenceOutput: metadata,
    },
  } as TMessageContentParts;
  expect(referencesFromAssistantMessage(false, false, [part])).toMatchObject([
    { kind: 'task', id: 1253 },
    { kind: 'work_order', id: 1253 },
  ]);
  const corrupt = {
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      id: 'typed-preview',
      name: 'leaf_query_local_work_sql',
      output: legacyReferences,
      workReferenceOutput: '{bad',
    },
  } as TMessageContentParts;
  expect(referencesFromAssistantMessage(false, false, [corrupt])).toEqual([]);
});

test('reads preserved reference metadata from the exact historical clipping format', () => {
  const output = legacyWorkOutput(legacyReferences);
  expect(output).toHaveLength(2000);
  expect(() => JSON.parse(output)).toThrow();
  expect(referencesFromTool('leaf_query_local_work_sql', output)).toEqual([
    {
      kind: 'subtask',
      scope: 'authorized_group_system_captures',
      groupId: '764',
      id: 9512,
      taskId: 2124,
      sourceId: 'system:subtask:2124:9512',
      label: 'Contact the contractor',
    },
  ]);
});

test.each([
  (output: string) => output.replace('4000 chars', '1000 chars'),
  (output: string) => output.replace('2000 limit', '2001 limit'),
  (output: string) => output.replace('4000 chars', '9007199254740993 chars'),
  (output: string) =>
    output.replace('tail', 'tail\n\n… [truncated: 4000 chars exceeded 2000 limit] …\n\n'),
  (output: string) => output.replace('"id":9512', '"id":951x'),
  (output: string) => output.replace('system:subtask:2124:9512', 'unsafe:subtask:2124:9512'),
  (output: string) => output.replace('"groupId":"764","id":9512', '"groupId":"765","id":9512'),
  (output: string) => output.replace('"taskId":2124', '"taskId":-124'),
])('rejects malformed clipping or unverified metadata (%#)', (change) => {
  expect(
    referencesFromTool('leaf_query_local_work_sql', change(legacyWorkOutput(legacyReferences))),
  ).toEqual([]);
});

test('does not apply historical SQL decoding to other tools or user-submitted messages', () => {
  const output = legacyWorkOutput(legacyReferences);
  expect(referencesFromTool('leaf_get_captured_task', output)).toEqual([]);
  const content = [
    { type: ContentTypes.TOOL_CALL, tool_call: { name: 'leaf_query_local_work_sql', output } },
  ] as TMessageContentParts[];
  expect(referencesFromAssistantMessage(true, true, content)).toEqual([]);
  expect(referencesFromAssistantMessage(false, true, content)).toEqual([]);
});

test('rejects clipping inside the reference metadata itself', () => {
  const marker = '\n\n… [truncated: 4000 chars exceeded 2000 limit] …\n\n';
  const output = legacyWorkOutput(legacyReferences)
    .replace(marker, '')
    .replace('Contact the contractor', `Contact${marker} the contractor`);
  expect(output).toHaveLength(2000);
  expect(referencesFromTool('leaf_query_local_work_sql', output)).toEqual([]);
});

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

test('keeps server-verified references from detailed SQL results over 512 KiB', () => {
  const output = JSON.stringify({
    success: true,
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      rows: [],
      detail: 'x'.repeat(600 * 1024),
      selectableReferences: [
        {
          kind: 'subtask',
          groupId: '764',
          id: 9458,
          taskId: 2104,
          sourceId: 'system:subtask:2104:9458',
          label: 'Record the access restriction in the visitor system.',
        },
      ],
    },
  });

  expect(output.length).toBeGreaterThan(512 * 1024);
  expect(referencesFromTool('leaf_query_local_work_sql', output)).toMatchObject([
    { kind: 'subtask', groupId: '764', id: 9458, taskId: 2104 },
  ]);
});

test('retains exact source references from the typed oversized SQL result only', () => {
  const reference = {
    kind: 'task',
    groupId: '764',
    id: 2032,
    sourceId: 'system:task:2032',
    label: 'Work Permit Application - A-4-2',
  };
  const output = JSON.stringify({
    success: false,
    code: 'WORK_SQL_RESULT_TOO_LARGE',
    data: {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      selectableReferences: [reference],
    },
  });
  expect(referencesFromTool('leaf_query_local_work_sql', output)).toMatchObject([
    { kind: 'task', groupId: '764', id: 2032, sourceId: reference.sourceId },
  ]);
  expect(
    referencesFromTool(
      'leaf_query_local_work_sql',
      JSON.stringify({ success: false, code: 'WORK_SQL_REFERENCES_TOO_LARGE', data: output }),
    ),
  ).toEqual([]);
});

test('keeps verified references from the current message when conversation references are empty', () => {
  const currentMessageReference = {
    kind: 'subtask' as const,
    groupId: '764',
    id: 9436,
    taskId: 2095,
    sourceId: 'system:subtask:2095:9436',
    label: 'Inspect, document, and clear the boxes.',
  };
  expect(mergeWorkReferences([], [currentMessageReference])).toEqual([currentMessageReference]);
});

const verifiedSubtask: WorkReference = {
  kind: 'subtask',
  scope: 'authorized_group_system_captures',
  groupId: '764',
  id: 9512,
  taskId: 2124,
  sourceId: 'system:subtask:2124:9512',
  label: 'Contact the contractor',
};

test('makes a historical SQL subtask parent selectable before viewport hydration', () => {
  const references = referencesFromAssistantMessage(false, false, [
    {
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        name: 'leaf_query_local_work_sql',
        output: legacyWorkOutput(legacyReferences),
      },
    },
  ] as TMessageContentParts[]);
  expect(mergeWorkReferences(references)).toEqual([
    verifiedSubtask,
    {
      kind: 'task',
      scope: 'authorized_group_system_captures',
      groupId: '764',
      id: 2124,
      sourceId: 'system:task:2124',
      label: 'Task #2124',
    },
  ]);
});

test('preserves an explicit parent source and does not confuse a same-number Work Order', () => {
  const parent: WorkReference = {
    kind: 'task',
    groupId: '764',
    id: 2124,
    sourceId: 'system:task:2124',
    label: 'Verified parent title',
  };
  const order: WorkReference = {
    ...parent,
    kind: 'work_order',
    sourceId: 'system:work_order:2124',
    label: 'A different work order',
  };
  expect(mergeWorkReferences([verifiedSubtask], [parent, order])).toEqual([
    verifiedSubtask,
    parent,
    order,
  ]);
});

test('deduplicates a parent shared by multiple subtasks while keeping Groups separate', () => {
  const second: WorkReference = {
    ...verifiedSubtask,
    id: 9513,
    sourceId: 'system:subtask:2124:9513',
  };
  const otherGroup = { ...verifiedSubtask, groupId: '765' };
  const parents = mergeWorkReferences([verifiedSubtask, second, otherGroup]).filter(
    (reference) => reference.kind === 'task',
  );
  expect(parents).toMatchObject([
    { groupId: '764', id: 2124 },
    { groupId: '765', id: 2124 },
  ]);
});

test.each<Partial<WorkReference>>([
  { scope: undefined },
  { taskId: undefined },
  { taskId: 0 },
  { taskId: Number.MAX_SAFE_INTEGER + 1 },
  { groupId: 'invalid' },
  { sourceId: 'system:subtask:9999:9512' },
  { sourceId: 'system:unverified' },
])('does not infer a parent without a canonical shared association (%#)', (change) => {
  expect(
    mergeWorkReferences([{ ...verifiedSubtask, ...change }]).some(
      (reference) => reference.kind === 'task',
    ),
  ).toBe(false);
});

test('never restores parents from conflicting subtask or Task provenance', () => {
  expect(
    mergeWorkReferences(
      [verifiedSubtask],
      [{ ...verifiedSubtask, taskId: 9999, sourceId: 'system:subtask:9999:9512' }],
    ),
  ).toEqual([]);
  const parent: WorkReference = {
    kind: 'task',
    groupId: '764',
    id: 2124,
    sourceId: 'system:task:2124',
    label: 'Parent',
  };
  expect(
    mergeWorkReferences([verifiedSubtask, parent], [{ ...parent, sourceId: 'another-capture' }]),
  ).toEqual([verifiedSubtask]);
});

test('retains historical Task conflicts through message, conversation and hydration merges', () => {
  const parent: WorkReference = {
    kind: 'task',
    groupId: '764',
    id: 2124,
    sourceId: 'system:task:2124',
    label: 'Parent',
  };
  const part = (references: WorkReference[]): TMessageContentParts => ({
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      name: 'leaf_query_local_work_sql',
      output: JSON.stringify({
        success: true,
        data: {
          scope: 'authorized_group_system_captures',
          groupId: '764',
          selectableReferences: references,
        },
      }),
    },
  });
  const conflict = { ...parent, sourceId: 'system:other-capture' };
  for (const messages of [
    [{ isCreatedByUser: false, content: [part([parent, conflict, verifiedSubtask])] }],
    [
      { isCreatedByUser: false, content: [part([parent, verifiedSubtask])] },
      { isCreatedByUser: false, content: [part([conflict])] },
    ],
  ]) {
    const history = messageEvidence(messages);
    expect(history.conflicts).toContain('task:764:2124');
    const merged = mergeEvidence(history, { references: [verifiedSubtask, parent], conflicts: [] });
    expect(selectableWorkReferences(merged)).toEqual([verifiedSubtask]);
  }
});

test('projects parents only at the UI boundary and retains a later explicit capture source', () => {
  const hydrated = mergeEvidence({ references: [verifiedSubtask], conflicts: [] });
  expect(hydrated.references).toEqual([verifiedSubtask]);
  expect(selectableWorkReferences(hydrated).some((reference) => reference.kind === 'task')).toBe(
    true,
  );
  const explicit: WorkReference = {
    kind: 'task',
    groupId: '764',
    id: 2124,
    sourceId: 'capture-original',
    label: 'Verified explicit Task',
  };
  const merged = mergeEvidence(hydrated, { references: [explicit], conflicts: [] });
  expect(merged.conflicts).toEqual([]);
  expect(selectableWorkReferences(merged)).toEqual([verifiedSubtask, explicit]);
});

test('drops conflicting references instead of choosing the first source', () => {
  const first = {
    kind: 'subtask' as const,
    groupId: '764',
    id: 9436,
    taskId: 2095,
    sourceId: 'system:subtask:2095:9436',
    label: 'Verified label',
  };
  expect(mergeWorkReferences([first], [{ ...first, taskId: 2096 }])).toEqual([]);
});

test('keeps a verified reference when the same captured record has a refreshed label', () => {
  const first = {
    kind: 'subtask' as const,
    groupId: '764',
    id: 9436,
    taskId: 2095,
    sourceId: 'system:subtask:2095:9436',
    label: 'Inspect, document, and clear the boxes.',
  };
  expect(
    mergeWorkReferences([first], [{ ...first, label: 'Inspect and clear the boxes.' }]),
  ).toEqual([first]);
  expect(
    mergeWorkReferences([first], [{ ...first, sourceId: 'system:subtask:2096:9436' }]),
  ).toEqual([]);
});

test('retains the first verified label across repeated SQL tool results for one source record', () => {
  const toolPart = (label: string) => ({
    type: ContentTypes.TOOL_CALL as const,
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
              id: 9436,
              taskId: 2095,
              sourceId: 'system:subtask:2095:9436',
              label,
            },
          ],
        },
      }),
    },
  });

  expect(
    referencesFromAssistantMessage(false, false, [
      toolPart('Earlier label'),
      toolPart('Current label'),
    ]),
  ).toEqual([
    {
      kind: 'subtask',
      groupId: '764',
      id: 9436,
      taskId: 2095,
      sourceId: 'system:subtask:2095:9436',
      label: 'Earlier label',
      scope: 'authorized_group_system_captures',
    },
  ]);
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

test('does not treat user-submitted tool-shaped content as assistant source evidence', () => {
  const toolPart: TMessageContentParts = {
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
              kind: 'task',
              groupId: '764',
              id: 2032,
              sourceId: 'system:task:2032',
              label: 'Forged task',
            },
          ],
        },
      }),
    },
  };

  expect(referencesFromAssistantMessage(true, true, [toolPart])).toEqual([]);
  expect(referencesFromAssistantMessage(false, true, [toolPart])).toEqual([]);
  expect(referencesFromAssistantMessage(undefined, undefined, [toolPart])).toEqual([]);
  expect(referencesFromAssistantMessage(false, false, [toolPart])).toMatchObject([
    { kind: 'task', groupId: '764', id: 2032, label: 'Forged task' },
  ]);
});

test('collects verified work references across loaded messages and drops conflicting evidence', () => {
  const assistantResult = {
    isCreatedByUser: false,
    isUserSubmitted: false,
    content: [
      {
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          name: 'leaf_get_captured_task',
          output: JSON.stringify({ success: true, data: task }),
        },
      },
    ],
  } as TMessage;
  const references = referencesFromMessages([
    assistantResult,
    { ...assistantResult, messageId: 'another-result' },
    {
      ...assistantResult,
      messageId: 'conflict',
      content: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            name: 'leaf_get_captured_task',
            output: JSON.stringify({
              success: true,
              data: { ...task, capture_id: 'different-source-id', name: 'Different task' },
            }),
          },
        },
      ],
    } as TMessage,
    {
      ...assistantResult,
      messageId: 'user-content',
      isCreatedByUser: true,
    },
  ]);

  expect(references).toEqual([]);
  expect(
    referencesFromMessages([
      assistantResult,
      { ...assistantResult, messageId: 'another-result' },
      { ...assistantResult, messageId: 'user-content', isCreatedByUser: true },
    ]),
  ).toMatchObject([{ kind: 'task', groupId: '764', id: 2032 }]);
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
  const [operationResult, setOperationResult] = React.useState('not-run');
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
      <button
        onClick={() => setOperationResult(String(selection.captureSubmittedSelection('prompt-1')))}
      >
        {'capture'}
      </button>
      <button
        onClick={() =>
          setOperationResult(String(selection.captureSubmittedSelection('selection-source')))
        }
      >
        {'capture source'}
      </button>
      <button
        onClick={() => {
          const clientCopy = selection.copySubmittedSelection('selection-source', 'client-steer-1');
          const serverCopy = clientCopy
            ? selection.copySubmittedSelection('client-steer-1', 'server-steer-1')
            : false;
          setOperationResult(String(clientCopy && serverCopy));
        }}
      >
        {'copy steer source'}
      </button>
      <button
        onClick={() =>
          selection.prepareReplyFromAssistant('answer-sibling', 'prompt-1', 'Wrong branch')
        }
      >
        {'prepare sibling'}
      </button>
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
      <span data-testid="selection-operation-result">{operationResult}</span>
      <span data-testid="selection-persistence-error">{String(selection.persistenceError)}</span>
    </>
  );
}

function AssociationProbe({ captureId, lookupId }: { captureId: string; lookupId: string }) {
  const [result, setResult] = React.useState('not-run');
  const selection = useWorkSelection();
  if (!selection) return null;
  return (
    <>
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
        {'select association chat'}
      </button>
      <button
        onClick={() => {
          for (let id = 1; id <= 99; id++) {
            selection.toggle({
              kind: 'task',
              groupId: '764',
              id,
              sourceId: `large-source-${id}-` + 's'.repeat(240),
              label: `Large work item ${id} ` + 'L'.repeat(490),
            });
          }
        }}
      >
        {'add oversized selection'}
      </button>
      <button
        onClick={() =>
          selection.toggle({
            kind: 'whatsapp_chat',
            accountId: '9f5036fd-0e12-4d36-8dce-8ef9a761e299',
            chatId: 'two@s.whatsapp.net',
            label: 'Two',
          })
        }
      >
        {'select replacement chat'}
      </button>
      <button onClick={() => setResult(String(selection.captureSubmittedSelection(captureId)))}>
        {'capture association'}
      </button>
      <button onClick={() => setResult(String(selection.getSubmittedSelection(lookupId) != null))}>
        {'lookup association'}
      </button>
      <output data-testid="association-operation-result">{result}</output>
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
      messages={
        [
          {
            messageId: 'prompt-1',
            isCreatedByUser: true,
            text: withSelectedReferences('Draft a response', [chat]),
          },
          {
            messageId: 'answer-1',
            parentMessageId: 'prompt-1',
            isCreatedByUser: false,
            content: [],
          },
          {
            messageId: 'answer-sibling',
            parentMessageId: 'prompt-1',
            isCreatedByUser: false,
            content: [],
          },
        ] as never
      }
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
    { messageId: 'answer-1', parentMessageId: 'prompt-1', isCreatedByUser: false, content: [] },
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

test('same owner does not reuse a selection when another conversation has a different UUID identity', () => {
  const conversationAUserMessageId = '5f6aa1e8-0959-4cb7-a922-0e1be16af87d';
  const conversationBUserMessageId = 'ca2c746b-7a37-4298-981f-86db5fdfe541';
  const view = render(
    <WorkSelectionProvider
      key="conversation-a"
      userId="shared-owner"
      messages={
        [
          {
            messageId: conversationAUserMessageId,
            conversationId: 'conversation-a',
            isCreatedByUser: true,
          },
        ] as never
      }
    >
      <AssociationProbe
        captureId={conversationAUserMessageId}
        lookupId={conversationBUserMessageId}
      />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('select association chat'));
  fireEvent.click(screen.getByText('capture association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('true');

  view.rerender(
    <WorkSelectionProvider
      key="conversation-b"
      userId="shared-owner"
      messages={
        [
          {
            messageId: conversationBUserMessageId,
            conversationId: 'conversation-b',
            isCreatedByUser: true,
          },
        ] as never
      }
    >
      <AssociationProbe
        captureId={conversationBUserMessageId}
        lookupId={conversationBUserMessageId}
      />
    </WorkSelectionProvider>,
  );
  fireEvent.click(screen.getByText('lookup association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('false');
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
  const messages = [
    { messageId: 'prompt-1', isCreatedByUser: true },
    { messageId: 'answer-1', parentMessageId: 'prompt-1', isCreatedByUser: false, content: [] },
  ] as never;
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
  const messages = [
    { messageId: 'prompt-1', isCreatedByUser: true },
    { messageId: 'answer-1', parentMessageId: 'prompt-1', isCreatedByUser: false, content: [] },
  ] as never;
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
  const messages = [
    { messageId: 'prompt-1', isCreatedByUser: true },
    { messageId: 'answer-1', parentMessageId: 'prompt-1', isCreatedByUser: false, content: [] },
  ] as never;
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

test('fails closed when a submitted or copied selection cannot be persisted', () => {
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
    expect(screen.getByTestId('selection-operation-result')).toHaveTextContent('false');
    expect(
      window.sessionStorage.getItem(
        `leaf-submitted-selection-v1:${JSON.stringify(['storage-denied-owner', 'prompt-1'])}`,
      ),
    ).toBeNull();
    expect(screen.getByTestId('selection-persistence-error')).toHaveTextContent('true');
  } finally {
    write.mockRestore();
  }

  fireEvent.click(screen.getByText('capture'));
  expect(screen.getByTestId('selection-operation-result')).toHaveTextContent('true');
  expect(
    window.sessionStorage.getItem(
      `leaf-submitted-selection-v1:${JSON.stringify(['storage-denied-owner', 'prompt-1'])}`,
    ),
  ).toContain('one@s.whatsapp.net');

  fireEvent.click(screen.getByText('capture source'));
  const copyWrite = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('STORAGE_DENIED');
  });
  try {
    fireEvent.click(screen.getByText('copy steer source'));
    expect(screen.getByTestId('selection-operation-result')).toHaveTextContent('false');
    expect(
      window.sessionStorage.getItem(
        `leaf-submitted-selection-v1:${JSON.stringify(['storage-denied-owner', 'client-steer-1'])}`,
      ),
    ).toBeNull();
  } finally {
    copyWrite.mockRestore();
  }
  fireEvent.click(screen.getByText('copy steer source'));
  expect(screen.getByTestId('selection-operation-result')).toHaveTextContent('true');
  expect(
    window.sessionStorage.getItem(
      `leaf-submitted-selection-v1:${JSON.stringify(['storage-denied-owner', 'server-steer-1'])}`,
    ),
  ).toContain('one@s.whatsapp.net');
});

test('invalidates stale associations on replacement mismatch and rejects oversized selections', () => {
  const staleMessageId = 'f39006f6-8371-4ee6-bc86-7702c3756723';
  const staleKey = `leaf-submitted-selection-v1:${JSON.stringify(['association-owner', staleMessageId])}`;
  render(
    <WorkSelectionProvider userId="association-owner" messages={[]}>
      <AssociationProbe captureId={staleMessageId} lookupId={staleMessageId} />
    </WorkSelectionProvider>,
  );

  fireEvent.click(screen.getByText('select association chat'));
  fireEvent.click(screen.getByText('capture association'));
  expect(window.sessionStorage.getItem(staleKey)).toContain('one@s.whatsapp.net');

  fireEvent.click(screen.getByText('select replacement chat'));
  fireEvent.click(screen.getByText('capture association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('false');
  expect(window.sessionStorage.getItem(staleKey)).toBeNull();
  fireEvent.click(screen.getByText('lookup association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('false');

  // Reuse the same identity to ensure an oversize replacement also clears a
  // previously persisted and in-memory association for that ID.
  fireEvent.click(screen.getByText('capture association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('true');
  expect(window.sessionStorage.getItem(staleKey)).not.toBeNull();
  fireEvent.click(screen.getByText('add oversized selection'));
  fireEvent.click(screen.getByText('capture association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('false');
  expect(window.sessionStorage.getItem(staleKey)).toBeNull();
  fireEvent.click(screen.getByText('lookup association'));
  expect(screen.getByTestId('association-operation-result')).toHaveTextContent('false');
});

test('associates a steer selection only with the exact assistant branch that contains its IDs', () => {
  const messages = [
    { messageId: 'prompt-1', isCreatedByUser: true },
    {
      messageId: 'answer-1',
      parentMessageId: 'prompt-1',
      isCreatedByUser: false,
      content: [
        {
          type: ContentTypes.STEER,
          steer: 'Use this selected chat',
          clientSteerId: 'client-steer-1',
          steerId: 'server-steer-1',
        },
      ],
    },
    {
      messageId: 'answer-sibling',
      parentMessageId: 'prompt-1',
      isCreatedByUser: false,
      content: [{ type: ContentTypes.TEXT, text: 'client-steer-1 server-steer-1' }],
    },
  ] as never;
  render(
    <WorkSelectionProvider userId="steer-owner" messages={messages}>
      <DraftProbe />
    </WorkSelectionProvider>,
  );

  fireEvent.click(screen.getByText('select chat'));
  fireEvent.click(screen.getByText('capture source'));
  fireEvent.click(screen.getByText('copy steer source'));
  fireEvent.click(screen.getByText('prepare'));
  expect(screen.getByRole('status')).toHaveTextContent('Suggested response');
  fireEvent.click(screen.getByText('dismiss'));

  fireEvent.click(screen.getByText('prepare sibling'));
  expect(screen.getByRole('status')).toHaveTextContent('');
});
