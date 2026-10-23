import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { useQueries } from '@tanstack/react-query';
import {
  ContentTypes,
  QueryKeys,
  dataService,
  getToolCallPreviewRevision,
  hasToolCallPreview,
} from 'librechat-data-provider';
import type { FullToolCall } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { SelectedReference, WorkReference } from './work';
import {
  MAX_WHATSAPP_REPLY_RECIPIENTS,
  mergeWorkReferences,
  referenceKey,
  referencesFromMessages,
  referencesFromTool,
} from './work';
import { InlineWorkReferencesProvider } from './inlineReferences';

const submittedSelections = new Map<string, SelectedReference[]>();
const invalidSubmittedSelections = new Set<string>();
const MAX_SELECTED_REFERENCES = 100;
const WORK_REFERENCE_TOOLS = new Set([
  'leaf_query_local_work_sql',
  'leaf_search_captured_tasks',
  'leaf_get_captured_task',
  'leaf_get_captured_work_order_references',
  'leaf_get_captured_work_order',
]);
type PreviewReferencePart = {
  conversationId: string;
  messageId: string;
  partIndex: number;
  toolCallId: string;
  stepId?: string;
  agentId?: string;
  revision: string;
};

function PreviewReferenceLoader({
  parts,
  onLoaded,
}: {
  parts: PreviewReferencePart[];
  onLoaded: (references: WorkReference[]) => void;
}) {
  const queries = useQueries({
    queries: parts.map((part) => ({
      queryKey: [
        QueryKeys.toolCallPart,
        part.conversationId,
        part.messageId,
        part.toolCallId,
        part.stepId ?? '',
        part.agentId ?? '',
        part.revision,
      ],
      queryFn: () =>
        dataService.getToolCallPart({
          conversationId: part.conversationId,
          messageId: part.messageId,
          partIndex: part.partIndex,
          toolCallId: part.toolCallId,
          stepId: part.stepId,
          agentId: part.agentId,
        }),
      staleTime: Infinity,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    })),
  });
  const serializedReferences = JSON.stringify(
    mergeWorkReferences(
      ...queries.map(({ data }) => {
        const call = data?.tool_call;
        if (!call || !WORK_REFERENCE_TOOLS.has(call.name ?? '') || typeof call.output !== 'string')
          return [];
        return referencesFromTool(call.name ?? '', call.output).filter(
          (reference): reference is WorkReference =>
            reference.kind === 'task' ||
            reference.kind === 'subtask' ||
            reference.kind === 'work_order',
        );
      }),
    ),
  );
  useEffect(() => {
    onLoaded(JSON.parse(serializedReferences) as WorkReference[]);
  }, [onLoaded, serializedReferences]);
  return null;
}
const unchangedText = (value: string) =>
  value === value.trim() &&
  Array.from(value).every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127;
  });
const storedReference = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('whatsapp_chat'),
      accountId: z.string().uuid(),
      chatId: z.string().min(1).max(512).refine(unchangedText),
      label: z.string().min(1).max(512).refine(unchangedText),
    })
    .strict(),
  z
    .object({
      kind: z.enum(['task', 'subtask', 'work_order', 'unit', 'resident', 'group_user']),
      groupId: z
        .string()
        .regex(/^[1-9]\d*$/)
        .refine((value) => Number.isSafeInteger(Number(value))),
      id: z.number().int().positive().safe(),
      taskId: z.number().int().positive().safe().optional(),
      houseId: z.number().int().positive().safe().optional(),
      sourceId: z.string().min(1).max(256).refine(unchangedText),
      label: z.string().min(1).max(512).refine(unchangedText),
    })
    .strict(),
]);
const storedSelection = z
  .array(storedReference)
  .min(1)
  .max(MAX_SELECTED_REFERENCES)
  .refine(
    (items) =>
      items.filter((item) => item.kind === 'whatsapp_chat').length <= MAX_WHATSAPP_REPLY_RECIPIENTS,
  )
  .refine((items) => {
    const workGroups = new Set(
      items.filter((item) => item.kind !== 'whatsapp_chat').map((item) => item.groupId),
    );
    return workGroups.size <= 1;
  });

function selectionKey(userId: string, messageId: string): string {
  // Composer message IDs and client/server steer IDs are minted as UUIDs, so
  // the owner + ID pair remains unique across conversations and provider remounts.
  return `leaf-submitted-selection-v1:${JSON.stringify([userId, messageId])}`;
}

function submittedSelectionKey(userId: string, messageId: string): string {
  return JSON.stringify([userId, messageId]);
}

function invalidateSubmittedSelection(userId: string, messageId: string): boolean {
  const key = submittedSelectionKey(userId, messageId);
  submittedSelections.delete(key);
  try {
    const storageKey = selectionKey(userId, messageId);
    window.sessionStorage.removeItem(storageKey);
    if (window.sessionStorage.getItem(storageKey) === null) {
      invalidSubmittedSelections.delete(key);
      return true;
    }
  } catch {
    // Keep an in-memory tombstone so the old value cannot be read this session.
  }
  invalidSubmittedSelections.add(key);
  return false;
}

function readSubmittedSelection(
  userId: string,
  messageId: string,
): SelectedReference[] | undefined {
  if (invalidSubmittedSelections.has(submittedSelectionKey(userId, messageId))) return undefined;
  try {
    const value = window.sessionStorage.getItem(selectionKey(userId, messageId));
    if (!value || value.length > 65536) return undefined;
    const parsed = storedSelection.safeParse(JSON.parse(value));
    if (!parsed.success || !parsed.data.some((item) => item.kind === 'whatsapp_chat'))
      return undefined;
    const keys = new Set(parsed.data.map(referenceKey));
    if (keys.size !== parsed.data.length) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

function submittedSelection(userId: string, messageId: string): SelectedReference[] | undefined {
  if (invalidSubmittedSelections.has(submittedSelectionKey(userId, messageId))) return undefined;
  return (
    submittedSelections.get(submittedSelectionKey(userId, messageId)) ??
    readSubmittedSelection(userId, messageId)
  );
}

type EncodedSelection = { references: SelectedReference[]; serialized: string };

function encodeSubmittedSelection(selection: SelectedReference[]): EncodedSelection | undefined {
  try {
    const validated = storedSelection.parse(selection);
    const serialized = JSON.stringify(validated);
    return serialized.length <= 65536 ? { references: validated, serialized } : undefined;
  } catch {
    return undefined;
  }
}

function persistEncodedSelection(
  userId: string,
  messageId: string,
  encoded: EncodedSelection,
): boolean {
  const key = submittedSelectionKey(userId, messageId);
  const storageKey = selectionKey(userId, messageId);
  try {
    window.sessionStorage.setItem(storageKey, encoded.serialized);
    if (window.sessionStorage.getItem(storageKey) !== encoded.serialized) {
      invalidateSubmittedSelection(userId, messageId);
      return false;
    }
    invalidSubmittedSelections.delete(key);
    submittedSelections.set(
      key,
      encoded.references.map((item) => ({ ...item })),
    );
    if (submittedSelections.size > 100) {
      const oldest = submittedSelections.keys().next().value;
      if (oldest) submittedSelections.delete(oldest);
    }
    return true;
  } catch {
    invalidateSubmittedSelection(userId, messageId);
    return false;
  }
}

function persistSubmittedSelection(
  userId: string,
  messageId: string,
  selection: SelectedReference[],
): boolean {
  const encoded = encodeSubmittedSelection(selection);
  if (!encoded) {
    invalidateSubmittedSelection(userId, messageId);
    return false;
  }
  return persistEncodedSelection(userId, messageId, encoded);
}

function sameReferences(left: SelectedReference[], right: SelectedReference[]): boolean {
  if (left.length !== right.length) return false;
  const expected = new Map(
    left.map((reference) => [referenceKey(reference), JSON.stringify(reference)]),
  );
  return (
    expected.size === left.length &&
    right.every((reference) => expected.get(referenceKey(reference)) === JSON.stringify(reference))
  );
}

function selectionForAssistant(
  userId: string,
  parentMessageId: string,
  assistant: TMessage,
): SelectedReference[] | undefined {
  const candidates: SelectedReference[][] = [];
  const parentSelection = submittedSelection(userId, parentMessageId);
  if (parentSelection) candidates.push(parentSelection);

  if (Array.isArray(assistant.content)) {
    for (const part of assistant.content) {
      if (part?.type !== ContentTypes.STEER) continue;
      for (const id of [part.clientSteerId, part.steerId]) {
        if (typeof id !== 'string' || !id) continue;
        const selection = submittedSelection(userId, id);
        if (selection) candidates.push(selection);
      }
    }
  }

  if (candidates.length === 0) return undefined;
  const references = new Map<string, SelectedReference>();
  for (const candidate of candidates) {
    for (const reference of candidate) {
      const key = referenceKey(reference);
      const previous = references.get(key);
      if (previous && JSON.stringify(previous) !== JSON.stringify(reference)) return undefined;
      references.set(key, reference);
    }
  }
  const parsed = storedSelection.safeParse([...references.values()]);
  return parsed.success && parsed.data.some((item) => item.kind === 'whatsapp_chat')
    ? parsed.data
    : undefined;
}

type WorkSelection = {
  references: SelectedReference[];
  workReferences: WorkReference[];
  accountId: string;
  activeEditorKey: string | null;
  editorDirty: boolean;
  editorChangeBlocked: boolean;
  replyDraft: {
    messageId: string;
    text: string;
    references: SelectedReference[];
    recoveredFromStorage: boolean;
  } | null;
  persistenceError: boolean;
  captureSubmittedSelection: (messageId: string) => boolean;
  getSubmittedSelection: (messageId: string) => SelectedReference[] | undefined;
  copySubmittedSelection: (sourceId: string, targetId: string) => boolean;
  discardSubmittedSelection: (messageId: string) => void;
  canPrepareReplyFromAssistant: (
    parentMessageId: string | null | undefined,
    assistantMessageId: string | null | undefined,
  ) => boolean;
  prepareReplyFromAssistant: (
    messageId: string,
    parentMessageId: string | null | undefined,
    text: string,
  ) => void;
  dismissReplyDraft: () => void;
  toggle: (reference: SelectedReference) => void;
  openForEditing: (reference: WorkReference) => boolean;
  setEditorDirty: (dirty: boolean) => void;
  closeEditor: () => void;
  remove: (reference: SelectedReference) => void;
  clear: () => void;
};

const WorkSelectionContext = createContext<WorkSelection | null>(null);

export function WorkSelectionProvider({
  children,
  messages = [],
  userId = '',
  accountId = userId,
}: {
  children: ReactNode;
  messages?: TMessage[];
  userId?: string;
  accountId?: string;
}) {
  const [references, setReferences] = useState<SelectedReference[]>([]);
  const [activeEditorKey, setActiveEditorKey] = useState<string | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorChangeBlocked, setEditorChangeBlocked] = useState(false);
  const [replyDraft, setReplyDraft] = useState<{
    messageId: string;
    text: string;
    references: SelectedReference[];
    recoveredFromStorage: boolean;
  } | null>(null);
  const [persistenceError, setPersistenceError] = useState(false);
  const [selectionEdited, setSelectionEdited] = useState(false);
  const [hydratedReferenceState, setHydratedReferenceState] = useState<{
    key: string;
    references: WorkReference[];
  }>();
  const sourceMessages = useMemo(
    () => new Map(messages.map((message) => [message.messageId, message])),
    [messages],
  );
  const previewReferenceParts = useMemo(() => {
    const pending: PreviewReferencePart[] = [];
    for (const message of messages) {
      if (
        message.isCreatedByUser !== false ||
        message.isUserSubmitted === true ||
        !message.conversationId ||
        !message.messageId
      )
        continue;
      for (const [partIndex, part] of (message.content ?? []).entries()) {
        if (part?.type !== ContentTypes.TOOL_CALL) continue;
        const call = part.tool_call as FullToolCall;
        if (
          !WORK_REFERENCE_TOOLS.has(call.name ?? '') ||
          !hasToolCallPreview(call) ||
          call.outputTruncated !== true ||
          typeof call.id !== 'string' ||
          !call.id
        )
          continue;
        pending.push({
          conversationId: message.conversationId,
          messageId: message.messageId,
          partIndex,
          toolCallId: call.id,
          ...(typeof call.stepId === 'string' ? { stepId: call.stepId } : {}),
          ...(typeof part.agentId === 'string' ? { agentId: part.agentId } : {}),
          revision: getToolCallPreviewRevision(call),
        });
      }
    }
    return pending;
  }, [messages]);
  const previewReferenceKey = useMemo(
    () =>
      JSON.stringify(
        previewReferenceParts.map(
          ({ conversationId, messageId, toolCallId, stepId, agentId, revision }) =>
            [conversationId, messageId, toolCallId, stepId ?? '', agentId ?? '', revision].join(
              '\u0000',
            ),
        ),
      ),
    [previewReferenceParts],
  );
  const onPreviewReferencesLoaded = useCallback(
    (loaded: WorkReference[]) =>
      setHydratedReferenceState({ key: previewReferenceKey, references: loaded }),
    [previewReferenceKey],
  );
  const hydratedReferences = useMemo(
    () =>
      hydratedReferenceState?.key === previewReferenceKey ? hydratedReferenceState.references : [],
    [hydratedReferenceState, previewReferenceKey],
  );
  const workReferences = useMemo(() => {
    return mergeWorkReferences(referencesFromMessages(messages), hydratedReferences);
  }, [messages, hydratedReferences]);
  const exactChats = useCallback(
    (parentMessageId: string | null | undefined, assistantMessageId: string | null | undefined) => {
      if (
        !userId ||
        !parentMessageId ||
        sourceMessages.get(parentMessageId)?.isCreatedByUser !== true
      )
        return false;
      const assistant = assistantMessageId ? sourceMessages.get(assistantMessageId) : undefined;
      if (
        !assistant ||
        assistant.isCreatedByUser === true ||
        assistant.parentMessageId !== parentMessageId
      )
        return false;
      const submitted = selectionForAssistant(userId, parentMessageId, assistant);
      return (
        !!submitted &&
        ((!selectionEdited && references.length === 0) || sameReferences(submitted, references))
      );
    },
    [references, selectionEdited, sourceMessages, userId],
  );
  const value = useMemo<WorkSelection>(
    () => ({
      references,
      workReferences,
      accountId,
      activeEditorKey,
      editorDirty,
      editorChangeBlocked,
      replyDraft,
      persistenceError,
      captureSubmittedSelection: (messageId) => {
        if (!userId || !messageId || !references.some((item) => item.kind === 'whatsapp_chat'))
          return false;
        const snapshot = references.map((item) => ({ ...item }));
        const encoded = encodeSubmittedSelection(snapshot);
        if (!encoded) {
          invalidateSubmittedSelection(userId, messageId);
          setPersistenceError(true);
          return false;
        }
        const key = JSON.stringify([userId, messageId]);
        const stored = readSubmittedSelection(userId, messageId);
        if (stored) {
          const matches = sameReferences(stored, references);
          if (matches) {
            submittedSelections.set(
              key,
              stored.map((item) => ({ ...item })),
            );
          } else {
            invalidateSubmittedSelection(userId, messageId);
          }
          setPersistenceError(!matches);
          return matches;
        }
        const existing = submittedSelections.get(key);
        if (existing && !sameReferences(existing, references)) {
          invalidateSubmittedSelection(userId, messageId);
          setPersistenceError(true);
          return false;
        }
        const persisted = persistEncodedSelection(userId, messageId, encoded);
        setPersistenceError(!persisted);
        return persisted;
      },
      getSubmittedSelection: (messageId) => {
        if (!userId || !messageId) return undefined;
        const selection = submittedSelection(userId, messageId);
        return selection?.map((item) => ({ ...item }));
      },
      copySubmittedSelection: (sourceId, targetId) => {
        if (!userId || !sourceId || !targetId) return false;
        if (sourceId === targetId) return submittedSelection(userId, sourceId) != null;
        const source = submittedSelection(userId, sourceId);
        if (!source) return false;
        const stored = readSubmittedSelection(userId, targetId);
        if (stored) {
          const matches = sameReferences(stored, source);
          if (matches) {
            submittedSelections.set(
              submittedSelectionKey(userId, targetId),
              stored.map((item) => ({ ...item })),
            );
          } else {
            invalidateSubmittedSelection(userId, targetId);
          }
          setPersistenceError(!matches);
          return matches;
        }
        const persisted = persistSubmittedSelection(
          userId,
          targetId,
          source.map((item) => ({ ...item })),
        );
        setPersistenceError(!persisted);
        return persisted;
      },
      discardSubmittedSelection: (messageId) => {
        if (!userId || !messageId) return;
        setPersistenceError(!invalidateSubmittedSelection(userId, messageId));
      },
      canPrepareReplyFromAssistant: (parentMessageId, assistantMessageId) =>
        exactChats(parentMessageId, assistantMessageId),
      prepareReplyFromAssistant: (messageId, parentMessageId, text) => {
        if (
          !messageId ||
          !parentMessageId ||
          !text.trim() ||
          text.length > 10000 ||
          !exactChats(parentMessageId, messageId)
        )
          return;
        const assistant = sourceMessages.get(messageId);
        if (!assistant) return;
        const submitted = selectionForAssistant(userId, parentMessageId, assistant);
        if (!submitted) return;
        const sourceIds = new Set([parentMessageId]);
        if (Array.isArray(assistant.content)) {
          for (const part of assistant.content) {
            if (part?.type !== ContentTypes.STEER) continue;
            if (part.clientSteerId) sourceIds.add(part.clientSteerId);
            if (part.steerId) sourceIds.add(part.steerId);
          }
        }
        setReplyDraft({
          messageId,
          text,
          references: submitted.map((item) => ({ ...item })),
          recoveredFromStorage: [...sourceIds].some(
            (id) =>
              submittedSelection(userId, id) != null &&
              !submittedSelections.has(JSON.stringify([userId, id])),
          ),
        });
      },
      dismissReplyDraft: () => setReplyDraft(null),
      toggle: (reference) => {
        const key = referenceKey(reference);
        if (
          references.some((item) => referenceKey(item) === key) &&
          activeEditorKey === key &&
          editorDirty
        ) {
          setEditorChangeBlocked(true);
          return;
        }
        setSelectionEdited(true);
        if (references.some((item) => referenceKey(item) === key))
          setActiveEditorKey((active) => (active === key ? null : active));
        setReferences((current) => {
          if (current.some((item) => referenceKey(item) === key))
            return current.filter((item) => referenceKey(item) !== key);
          if (current.length >= MAX_SELECTED_REFERENCES) return current;
          // One conversation selection never silently combines different Groups.
          const firstWork = current.find(
            (item): item is WorkReference => item.kind !== 'whatsapp_chat',
          );
          if (
            reference.kind !== 'whatsapp_chat' &&
            firstWork !== undefined &&
            firstWork.groupId !== reference.groupId
          )
            return current;
          const firstChat = current.find((item) => item.kind === 'whatsapp_chat');
          if (
            reference.kind === 'whatsapp_chat' &&
            firstChat?.kind === 'whatsapp_chat' &&
            firstChat.accountId !== reference.accountId
          )
            return current;
          if (
            reference.kind === 'whatsapp_chat' &&
            current.filter((item) => item.kind === 'whatsapp_chat').length >=
              MAX_WHATSAPP_REPLY_RECIPIENTS
          )
            return current;
          return [...current, reference];
        });
      },
      openForEditing: (reference) => {
        const key = referenceKey(reference);
        const alreadySelected = references.some((item) => referenceKey(item) === key);
        if (activeEditorKey !== null && activeEditorKey !== key && editorDirty) {
          setEditorChangeBlocked(true);
          return false;
        }
        const firstWork = references.find(
          (item): item is WorkReference => item.kind !== 'whatsapp_chat',
        );
        if (
          !alreadySelected &&
          (references.length >= MAX_SELECTED_REFERENCES ||
            (firstWork !== undefined && firstWork.groupId !== reference.groupId))
        )
          return false;
        setEditorChangeBlocked(false);
        setSelectionEdited(true);
        if (!alreadySelected) setReferences((current) => [...current, reference]);
        if (activeEditorKey !== key) setEditorDirty(false);
        setActiveEditorKey(key);
        return true;
      },
      setEditorDirty: (dirty) => {
        setEditorDirty(dirty);
        if (!dirty) setEditorChangeBlocked(false);
      },
      closeEditor: () => {
        setEditorDirty(false);
        setEditorChangeBlocked(false);
        setActiveEditorKey(null);
      },
      remove: (reference) => {
        const key = referenceKey(reference);
        if (activeEditorKey === key && editorDirty) {
          setEditorChangeBlocked(true);
          return;
        }
        setEditorChangeBlocked(false);
        setActiveEditorKey((active) => (active === key ? null : active));
        setSelectionEdited(true);
        setReferences((current) => current.filter((item) => referenceKey(item) !== key));
      },
      clear: () => {
        if (activeEditorKey !== null && editorDirty) {
          setEditorChangeBlocked(true);
          return;
        }
        setEditorChangeBlocked(false);
        setActiveEditorKey(null);
        setSelectionEdited(true);
        setReferences([]);
      },
    }),
    [
      references,
      workReferences,
      accountId,
      activeEditorKey,
      editorDirty,
      editorChangeBlocked,
      replyDraft,
      persistenceError,
      exactChats,
      sourceMessages,
      userId,
    ],
  );
  return (
    <WorkSelectionContext.Provider value={value}>
      <InlineWorkReferencesProvider references={workReferences}>
        {previewReferenceParts.length > 0 && (
          <PreviewReferenceLoader
            key={previewReferenceKey}
            parts={previewReferenceParts}
            onLoaded={onPreviewReferencesLoaded}
          />
        )}
        {children}
      </InlineWorkReferencesProvider>
    </WorkSelectionContext.Provider>
  );
}

export function useWorkSelection(): WorkSelection | null {
  return useContext(WorkSelectionContext);
}
