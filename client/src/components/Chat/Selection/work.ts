import { ContentTypes, parseWorkReferenceResult } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';

export type WorkReference = {
  kind: 'task' | 'subtask' | 'work_order' | 'unit' | 'resident' | 'group_user';
  groupId: string;
  id: number;
  taskId?: number;
  houseId?: number;
  sourceId: string;
  label: string;
  scope?: 'authorized_group_system_captures';
};
export type WhatsAppChatReference = {
  kind: 'whatsapp_chat';
  accountId: string;
  chatId: string;
  label: string;
};
export type SelectedReference = WorkReference | WhatsAppChatReference;

export function isSharedTaskReference(reference: WorkReference): boolean {
  return (
    reference.scope === 'authorized_group_system_captures' ||
    // Existing search drafts may have the canonical source ID without an explicit scope.
    (reference.kind === 'task' && reference.sourceId === `system:task:${reference.id}`)
  );
}

export type WorkReferenceEvidence = {
  references: WorkReference[];
  conflicts: string[];
};

/** Remove UUID-shaped source identifiers accidentally appended to user-facing names. */
export function displayReferenceName(value: string): string {
  return value
    .replace(/(?:\s*[·•|—-]\s*)?[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\s*$/i, '')
    .trim();
}

export const MAX_WHATSAPP_REPLY_RECIPIENTS = 20;
const MAX_WORK_REFERENCE_OUTPUT_LENGTH = 4 * 1024 * 1024;

const supportedTools = new Set([
  'leaf_query_local_work_sql',
  'leaf_search_captured_tasks',
  'leaf_get_captured_task',
  'leaf_get_captured_work_order_references',
  'leaf_get_captured_work_order',
  'leaf_personal_whatsapp_chats',
  'leaf_find_houses',
  'leaf_get_houses',
  'leaf_get_group_users',
  'leaf_find_group_users_by_role',
  'leaf_get_house_members',
  'leaf_find_house_members',
]);

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function groupId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
  );
}

function taskReference(value: unknown): WorkReference | undefined {
  const task = object(value);
  if (
    !task ||
    !groupId(task.group_id) ||
    !positiveId(task.task_id) ||
    typeof task.capture_id !== 'string' ||
    task.capture_id.length === 0
  )
    return undefined;
  return {
    kind: 'task',
    groupId: task.group_id,
    id: task.task_id,
    sourceId: task.capture_id,
    label: typeof task.name === 'string' && task.name.trim() ? task.name : `Task #${task.task_id}`,
  };
}

function subtaskReferences(value: unknown): WorkReference[] {
  const task = object(value);
  if (
    !task ||
    !groupId(task.group_id) ||
    !positiveId(task.task_id) ||
    typeof task.capture_id !== 'string' ||
    !task.capture_id ||
    !Array.isArray(task.subtasks) ||
    task.subtasks.length > 100
  )
    return [];
  return task.subtasks.flatMap((row) => {
    const subtask = object(row);
    const payload = object(subtask?.payload);
    if (!subtask || !positiveId(subtask.subtask_id)) return [];
    return [
      {
        kind: 'subtask' as const,
        groupId: task.group_id as string,
        id: subtask.subtask_id,
        taskId: task.task_id as number,
        sourceId: task.capture_id as string,
        label:
          typeof payload?.action === 'string' && payload.action.trim()
            ? payload.action
            : `Subtask #${subtask.subtask_id}`,
      },
    ];
  });
}

function workOrderReference(value: unknown): WorkReference | undefined {
  const detail = object(value);
  const snapshot = object(detail?.snapshot);
  const payload = object(snapshot?.source_payload);
  if (
    detail?.availability !== 'captured_snapshot' ||
    !snapshot ||
    !groupId(snapshot.group_id) ||
    !positiveId(snapshot.work_order_id) ||
    typeof snapshot.capture_id !== 'string' ||
    snapshot.capture_id.length === 0
  )
    return undefined;
  return {
    kind: 'work_order',
    groupId: snapshot.group_id,
    id: snapshot.work_order_id,
    sourceId: snapshot.capture_id,
    label:
      typeof payload?.title === 'string' && payload.title.trim() && payload.title.length <= 200
        ? payload.title.trim()
        : `Work Order #${snapshot.work_order_id}`,
  };
}

function communityReferences(name: string, value: unknown): WorkReference[] {
  const source = object(value);
  if (!source || !groupId(source.groupId) || source.completeness !== 'bounded_source_response')
    return [];
  if (
    !Array.isArray(source.content) ||
    source.content.length === 0 ||
    source.content.length > 200 ||
    source.content.some((part) => typeof part !== 'string')
  )
    return [];
  const content = source.content.join('\n');
  if (content.length > 512 * 1024) return [];
  if (name === 'leaf_get_group_users' || name === 'leaf_find_group_users_by_role') {
    const expected =
      name === 'leaf_get_group_users' ? 'get_users_by_group' : 'find_users_by_group_role';
    if (source.sourceTool !== expected || source.content.length !== 1) return [];
    let rows: unknown;
    try {
      rows = JSON.parse(content);
    } catch {
      return [];
    }
    if (!Array.isArray(rows) || rows.length > 200) return [];
    return rows.flatMap((row) => {
      const user = object(row);
      if (!user || !positiveId(user.id_user)) return [];
      const label =
        typeof user.legalname === 'string' && user.legalname.trim()
          ? user.legalname.trim().slice(0, 200)
          : `Group user #${user.id_user}`;
      return [
        {
          kind: 'group_user' as const,
          groupId: source.groupId as string,
          id: user.id_user,
          sourceId: String(user.id_user),
          label,
        },
      ];
    });
  }
  if (name === 'leaf_get_house_members' || name === 'leaf_find_house_members') {
    const expected = name === 'leaf_get_house_members' ? 'get_house_members' : 'find_house_members';
    if (source.sourceTool !== expected || !groupId(source.houseId)) return [];
    const rows = content.split(/\r?\n/).filter(Boolean);
    if (rows.length > 50) return [];
    return rows.flatMap((row) => {
      const match =
        /^ID: ([1-9]\d*) \| id_house: ([1-9]\d*) \| Name: (.*?) \| Phone: .*? \| Owner: [01] \| Tenant: [01]$/.exec(
          row,
        );
      if (!match || match[2] !== source.houseId) return [];
      const id = Number(match[1]);
      const houseId = Number(match[2]);
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(houseId)) return [];
      const label = match[3].trim().slice(0, 200) || `Resident #${id}`;
      return [
        {
          kind: 'resident' as const,
          groupId: source.groupId as string,
          id,
          houseId,
          sourceId: match[1],
          label,
        },
      ];
    });
  }
  if (
    (name === 'leaf_find_houses' && source.sourceTool !== 'find_houses') ||
    (name === 'leaf_get_houses' && source.sourceTool !== 'get_houses')
  )
    return [];
  const lines = content.split(/\r?\n/).filter(Boolean);
  if (lines.length > 200) return [];
  return lines.flatMap((line) => {
    const match = /^ID: ([1-9]\d*) \| Unit: ([^|]+) \| .*\bid_group: ([1-9]\d*)\b/.exec(line);
    if (!match || match[3] !== source.groupId) return [];
    const id = Number(match[1]);
    const unitId = match[2].trim();
    if (!Number.isSafeInteger(id) || !unitId || unitId.length > 200) return [];
    return [
      {
        kind: 'unit' as const,
        groupId: source.groupId as string,
        id,
        sourceId: match[1],
        label: unitId,
      },
    ];
  });
}

export function contactChannelsFromTool(
  name: string,
  output: string | null | undefined,
): Map<number, { email?: string; phone?: string }> {
  if (
    ![
      'leaf_get_group_users',
      'leaf_find_group_users_by_role',
      'leaf_get_house_members',
      'leaf_find_house_members',
    ].includes(name) ||
    !output ||
    output.length > 512 * 1024
  )
    return new Map();
  let result: Record<string, unknown> | undefined;
  try {
    result = object(JSON.parse(output));
  } catch {
    return new Map();
  }
  const data = object(result?.data);
  if (result?.success !== true || !data) return new Map();
  const source = object(data);
  const isGroupUsers = name === 'leaf_get_group_users' || name === 'leaf_find_group_users_by_role';
  if (
    !source ||
    !groupId(source.groupId) ||
    source.completeness !== 'bounded_source_response' ||
    !Array.isArray(source.content) ||
    source.content.length !== 1 ||
    typeof source.content[0] !== 'string' ||
    source.content[0].length > 512 * 1024
  )
    return new Map();
  let expectedTool: string;
  if (isGroupUsers) {
    expectedTool =
      name === 'leaf_get_group_users' ? 'get_users_by_group' : 'find_users_by_group_role';
  } else {
    expectedTool = name === 'leaf_get_house_members' ? 'get_house_members' : 'find_house_members';
  }
  if (source.sourceTool !== expectedTool) return new Map();
  if (!isGroupUsers) {
    if (!groupId(source.houseId)) return new Map();
    const channels = new Map<number, { email?: string; phone?: string }>();
    for (const line of source.content[0].split(/\r?\n/).filter(Boolean)) {
      const match =
        /^ID: ([1-9]\d*) \| id_house: ([1-9]\d*) \| Name: .*? \| Phone: (.*?) \| Owner: [01] \| Tenant: [01]$/.exec(
          line,
        );
      if (!match || match[2] !== source.houseId) continue;
      const phoneDigits = /^[+()\d.\-\s]{5,64}$/.test(match[3])
        ? match[3].replace(/[^+\d]/g, '')
        : '';
      const phone = /^\+?\d{5,15}$/.test(phoneDigits) ? phoneDigits : undefined;
      const id = Number(match[1]);
      if (phone && Number.isSafeInteger(id)) channels.set(id, { phone });
    }
    return channels;
  }
  let rows: unknown;
  try {
    rows = JSON.parse(source.content[0]);
  } catch {
    return new Map();
  }
  if (!Array.isArray(rows) || rows.length > 200) return new Map();
  const channels = new Map<number, { email?: string; phone?: string }>();
  for (const row of rows) {
    const user = object(row);
    if (!user || !positiveId(user.id_user)) continue;
    const email =
      typeof user.email === 'string' &&
      user.email.length <= 254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email.trim())
        ? user.email.trim()
        : undefined;
    const sourcePhone = user.phonenumber ?? user.phone;
    const phoneDigits =
      typeof sourcePhone === 'string' && /^[+()\d.\-\s]{5,64}$/.test(sourcePhone)
        ? sourcePhone.replace(/[^+\d]/g, '')
        : '';
    const phone = /^\+?\d{5,15}$/.test(phoneDigits) ? phoneDigits : undefined;
    if (email || phone) {
      channels.set(user.id_user, { ...(email ? { email } : {}), ...(phone ? { phone } : {}) });
    }
  }
  return channels;
}

export function referenceKey(reference: SelectedReference): string {
  return reference.kind === 'whatsapp_chat'
    ? `whatsapp_chat:${reference.accountId}:${reference.chatId}`
    : `${reference.kind}:${reference.groupId}:${reference.taskId ?? ''}:${reference.houseId ?? ''}:${reference.id}`;
}

const workTypeLabelKeys: Record<WorkReference['kind'], TranslationKeys> = {
  task: 'com_ui_leaf_work_type_task',
  subtask: 'com_ui_leaf_work_type_subtask',
  work_order: 'com_ui_leaf_work_type_work_order',
  unit: 'com_ui_leaf_work_type_unit',
  resident: 'com_ui_leaf_work_type_resident',
  group_user: 'com_ui_leaf_work_type_group_user',
};

export function workTypeLabel(reference: WorkReference): TranslationKeys {
  return workTypeLabelKeys[reference.kind];
}

function sameVerifiedReference(previous: WorkReference, next: WorkReference): boolean {
  return (
    previous.sourceId === next.sourceId &&
    previous.taskId === next.taskId &&
    previous.houseId === next.houseId
  );
}

/** Only typed, source-captured results become selectable; arbitrary model prose does not. */
export function referencesFromTool(
  name: string,
  output: string | null | undefined,
): SelectedReference[] {
  if (!supportedTools.has(name) || !output || output.length > MAX_WORK_REFERENCE_OUTPUT_LENGTH)
    return [];
  let result: Record<string, unknown> | undefined;
  try {
    result = object(JSON.parse(output));
  } catch {
    if (name !== 'leaf_query_local_work_sql') return [];
    result = object(parseWorkReferenceResult(output));
  }
  const oversizedWorkSqlResult =
    name === 'leaf_query_local_work_sql' &&
    result?.success === false &&
    result?.code === 'WORK_SQL_RESULT_TOO_LARGE';
  if (!result || (result.success !== true && !oversizedWorkSqlResult)) return [];
  const data = object(result.data);
  if (!data) return [];
  if (name === 'leaf_query_local_work_sql') {
    if (
      data.scope !== 'authorized_group_system_captures' ||
      !groupId(data.groupId) ||
      !Array.isArray(data.selectableReferences) ||
      data.selectableReferences.length > 100
    )
      return [];
    return data.selectableReferences.flatMap<SelectedReference>((value) => {
      const reference = object(value);
      if (
        !reference ||
        reference.groupId !== data.groupId ||
        !positiveId(reference.id) ||
        typeof reference.sourceId !== 'string' ||
        !reference.sourceId.startsWith('system:') ||
        typeof reference.label !== 'string' ||
        !reference.label.trim() ||
        reference.label.length > 200
      )
        return [];
      if (reference.kind === 'subtask') {
        if (!positiveId(reference.taskId)) return [];
        return [
          {
            kind: 'subtask' as const,
            scope: 'authorized_group_system_captures' as const,
            groupId: data.groupId as string,
            id: reference.id,
            taskId: reference.taskId,
            sourceId: reference.sourceId,
            label: reference.label,
          },
        ];
      }
      if (reference.kind !== 'task' && reference.kind !== 'work_order') return [];
      return [
        {
          kind: reference.kind,
          scope: 'authorized_group_system_captures' as const,
          groupId: data.groupId as string,
          id: reference.id,
          sourceId: reference.sourceId,
          label: reference.label,
        },
      ];
    });
  }
  if (
    name === 'leaf_find_houses' ||
    name === 'leaf_get_houses' ||
    name === 'leaf_get_group_users' ||
    name === 'leaf_find_group_users_by_role' ||
    name === 'leaf_get_house_members' ||
    name === 'leaf_find_house_members'
  )
    return communityReferences(name, data);
  if (name === 'leaf_personal_whatsapp_chats') {
    const page = object(data.page);
    if (
      typeof data.accountId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.accountId) ||
      !page ||
      !Array.isArray(page.items) ||
      page.items.length > 50
    )
      return [];
    const accountId = data.accountId;
    return page.items.flatMap((row) => {
      const chat = object(row);
      if (!chat || typeof chat.id !== 'string' || !chat.id || chat.id.length > 512) return [];
      return [
        {
          kind: 'whatsapp_chat' as const,
          accountId,
          chatId: chat.id,
          label: typeof chat.title === 'string' && chat.title.trim() ? chat.title : chat.id,
        },
      ];
    });
  }
  if (name === 'leaf_get_captured_work_order') {
    const reference = workOrderReference(data);
    return reference ? [reference] : [];
  }
  const rows = name === 'leaf_get_captured_task' ? [data] : data.tasks;
  if (!Array.isArray(rows) || rows.length > 25) return [];
  return rows.flatMap((row) => {
    const reference = taskReference(row);
    return reference ? [reference, ...subtaskReferences(row)] : [];
  });
}

/** User-submitted message payloads are never authoritative tool-result provenance. */
export function referencesFromAssistantMessage(
  isCreatedByUser: boolean | null | undefined,
  isUserSubmitted: boolean | undefined,
  content: TMessageContentParts[] | undefined,
): WorkReferenceEvidence {
  if (isCreatedByUser !== false || isUserSubmitted === true)
    return { references: [], conflicts: [] };
  const references: WorkReference[] = [];
  for (const part of content ?? []) {
    if (part?.type !== ContentTypes.TOOL_CALL) continue;
    const call = part.tool_call;
    if (
      !('name' in call) ||
      typeof call.name !== 'string' ||
      !('output' in call) ||
      typeof call.output !== 'string'
    )
      continue;
    // New previews retain exact identities; older servers still send only output.
    const sourceOutput =
      call.workReferenceOutput === undefined ? call.output : call.workReferenceOutput;
    const sourceReferences = referencesFromTool(call.name, sourceOutput);
    for (const reference of sourceReferences) {
      if (
        reference.kind !== 'task' &&
        reference.kind !== 'subtask' &&
        reference.kind !== 'work_order'
      )
        continue;
      references.push(reference);
    }
  }
  return mergeWorkReferences({ references, conflicts: [] });
}

/** Use source evidence from the loaded conversation so older replies survive reloads. */
export function referencesFromMessages(
  messages: Array<{
    isCreatedByUser?: boolean | null;
    isUserSubmitted?: boolean;
    content?: TMessageContentParts[];
  }>,
): WorkReferenceEvidence {
  return mergeWorkReferences(
    ...messages.map((message) =>
      referencesFromAssistantMessage(
        message.isCreatedByUser,
        message.isUserSubmitted,
        message.content,
      ),
    ),
  );
}

/** Merge conversation and current-message evidence without allowing conflicts to resolve by order. */
export function mergeWorkReferences(...groups: WorkReferenceEvidence[]): WorkReferenceEvidence {
  const byKey = new Map<string, WorkReference>();
  const conflicts = new Set<string>();
  for (const group of groups) {
    for (const key of group.conflicts) conflicts.add(key);
    for (const reference of group.references) {
      const key = `${reference.kind}:${reference.groupId}:${reference.id}`;
      const previous = byKey.get(key);
      if (previous) {
        if (!sameVerifiedReference(previous, reference)) conflicts.add(key);
      } else {
        byKey.set(key, reference);
      }
    }
  }
  return {
    references: [...byKey.entries()]
      .filter(([key]) => !conflicts.has(key))
      .map(([, reference]) => reference),
    conflicts: [...conflicts],
  };
}

/** Project parent links only after all message and hydration conflicts are merged. */
export function selectableWorkReferences(evidence: WorkReferenceEvidence): WorkReference[] {
  const conflicts = new Set(evidence.conflicts);
  const byKey = new Map(
    evidence.references.map((reference) => [
      `${reference.kind}:${reference.groupId}:${reference.id}`,
      reference,
    ]),
  );
  for (const [key, reference] of byKey) {
    if (
      conflicts.has(key) ||
      reference.kind !== 'subtask' ||
      reference.scope !== 'authorized_group_system_captures' ||
      !groupId(reference.groupId) ||
      !positiveId(reference.id) ||
      !positiveId(reference.taskId) ||
      reference.sourceId !== `system:subtask:${reference.taskId}:${reference.id}`
    )
      continue;
    const parentKey = `task:${reference.groupId}:${reference.taskId}`;
    if (byKey.has(parentKey) || conflicts.has(parentKey)) continue;
    byKey.set(parentKey, {
      kind: 'task',
      scope: reference.scope,
      groupId: reference.groupId,
      id: reference.taskId,
      sourceId: `system:task:${reference.taskId}`,
      label: `Task #${reference.taskId}`,
    });
  }
  return [...byKey.entries()]
    .filter(([key]) => !conflicts.has(key))
    .map(([, reference]) => reference);
}

/** Recognizes the identifier-bearing markers stored by older drafts. */
export function selectedReferenceDraftText(reference: SelectedReference): string {
  if (reference.kind === 'whatsapp_chat')
    return `[WhatsApp chat: ${reference.label} · account ${reference.accountId} · chat ${reference.chatId}]`;
  if (reference.kind === 'task')
    return `[Task #${reference.id}: ${reference.label} · Group ${reference.groupId}]`;
  if (reference.kind === 'subtask')
    return `[Subtask #${reference.id}: ${reference.label} · Task #${reference.taskId} · Group ${reference.groupId}]`;
  if (reference.kind === 'work_order')
    return `[Work order #${reference.id}: ${reference.label} · Group ${reference.groupId}]`;
  if (reference.kind === 'unit')
    return `[Unit ${reference.label} · House ID ${reference.id} · Group ${reference.groupId}]`;
  if (reference.kind === 'resident')
    return `[Resident: ${reference.label} · ID ${reference.id} · House ID ${reference.houseId} · Group ${reference.groupId}]`;
  return `[Contact: ${reference.label} · User ID ${reference.id} · Group ${reference.groupId}]`;
}

/** Keep the editable display text separate from the scoped source identity. */
export function appendSelectedReferenceLabels(
  draft: string,
  references: SelectedReference[],
): string {
  const labels = new Set(draft.split('\n'));
  const additions: string[] = [];
  for (const reference of references) {
    const name = displayReferenceName(reference.label).replace(/\s+/g, ' ');
    if (!name || labels.has(name)) continue;
    labels.add(name);
    additions.push(name);
  }
  if (additions.length === 0) return draft;
  const separator = draft && !draft.endsWith('\n') ? '\n' : '';
  return draft + separator + additions.join('\n');
}

/** Selected references are sent as explicit IDs, never as guessed identities. */
export function withSelectedReferences(text: string, references: SelectedReference[]): string {
  if (references.length === 0 || !text.trim()) return text;
  const unrepresented = references.filter(
    (reference) => !text.includes(selectedReferenceDraftText(reference)),
  );
  if (unrepresented.length === 0) return text;
  const lines = unrepresented.map((reference) => {
    if (reference.kind === 'whatsapp_chat')
      return `- Personal WhatsApp account ${reference.accountId}, chat ${reference.chatId}`;
    if (reference.kind === 'task') return `- Group ${reference.groupId}, Task #${reference.id}`;
    if (reference.kind === 'subtask')
      return `- Group ${reference.groupId}, Task #${reference.taskId}, Subtask #${reference.id}`;
    if (reference.kind === 'unit')
      return `- Group ${reference.groupId}, Unit ${reference.label}, House ID ${reference.id}`;
    if (reference.kind === 'resident')
      return `- Group ${reference.groupId}, House ID ${reference.houseId}, Resident ID ${reference.id}`;
    if (reference.kind === 'group_user')
      return `- Group ${reference.groupId}, Group user ID ${reference.id}`;
    return `- Group ${reference.groupId}, Work Order #${reference.id}`;
  });
  return `${text}\n\nSelected source references:\n${lines.join('\n')}`;
}
