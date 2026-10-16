import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { z } from 'zod';
import type { ReactNode } from 'react';
import type { TMessage } from 'librechat-data-provider';
import type { SelectedReference, WorkReference } from './work';
import { MAX_WHATSAPP_REPLY_RECIPIENTS, referenceKey } from './work';

const submittedSelections = new Map<string, SelectedReference[]>();
const MAX_SELECTED_REFERENCES = 100;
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
  return `leaf-submitted-selection-v1:${JSON.stringify([userId, messageId])}`;
}

function readSubmittedSelection(
  userId: string,
  messageId: string,
): SelectedReference[] | undefined {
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
  return (
    submittedSelections.get(JSON.stringify([userId, messageId])) ??
    readSubmittedSelection(userId, messageId)
  );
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

type WorkSelection = {
  references: SelectedReference[];
  replyDraft: {
    messageId: string;
    text: string;
    references: SelectedReference[];
    recoveredFromStorage: boolean;
  } | null;
  persistenceError: boolean;
  captureSubmittedSelection: (messageId: string) => void;
  canPrepareReplyFromAssistant: (parentMessageId: string | null | undefined) => boolean;
  prepareReplyFromAssistant: (
    messageId: string,
    parentMessageId: string | null | undefined,
    text: string,
  ) => void;
  dismissReplyDraft: () => void;
  toggle: (reference: SelectedReference) => void;
  remove: (reference: SelectedReference) => void;
  clear: () => void;
};

const WorkSelectionContext = createContext<WorkSelection | null>(null);

export function WorkSelectionProvider({
  children,
  messages = [],
  userId = '',
}: {
  children: ReactNode;
  messages?: TMessage[];
  userId?: string;
}) {
  const [references, setReferences] = useState<SelectedReference[]>([]);
  const [replyDraft, setReplyDraft] = useState<{
    messageId: string;
    text: string;
    references: SelectedReference[];
    recoveredFromStorage: boolean;
  } | null>(null);
  const [persistenceError, setPersistenceError] = useState(false);
  const [selectionEdited, setSelectionEdited] = useState(false);
  const sourceMessages = useMemo(
    () => new Map(messages.map((message) => [message.messageId, message])),
    [messages],
  );
  const exactChats = useCallback(
    (parentMessageId: string | null | undefined) => {
      if (
        !userId ||
        !parentMessageId ||
        sourceMessages.get(parentMessageId)?.isCreatedByUser !== true
      )
        return false;
      const submitted = submittedSelection(userId, parentMessageId);
      return (
        !!submitted &&
        submitted.some((item) => item.kind === 'whatsapp_chat') &&
        ((!selectionEdited && references.length === 0) || sameReferences(submitted, references))
      );
    },
    [references, selectionEdited, sourceMessages, userId],
  );
  const value = useMemo<WorkSelection>(
    () => ({
      references,
      replyDraft,
      persistenceError,
      captureSubmittedSelection: (messageId) => {
        if (!userId || !messageId || !references.some((item) => item.kind === 'whatsapp_chat'))
          return;
        const key = JSON.stringify([userId, messageId]);
        if (submittedSelections.has(key)) return;
        const snapshot = references.map((item) => ({ ...item }));
        try {
          const validated = storedSelection.parse(snapshot);
          const serialized = JSON.stringify(validated);
          if (serialized.length > 65536) throw new Error('SUBMITTED_SELECTION_TOO_LARGE');
          submittedSelections.set(key, snapshot);
          window.sessionStorage.setItem(selectionKey(userId, messageId), serialized);
          setPersistenceError(false);
        } catch {
          setPersistenceError(true);
        }
        if (submittedSelections.size > 100) {
          const oldest = submittedSelections.keys().next().value;
          if (oldest) submittedSelections.delete(oldest);
        }
      },
      canPrepareReplyFromAssistant: exactChats,
      prepareReplyFromAssistant: (messageId, parentMessageId, text) => {
        if (
          !messageId ||
          !parentMessageId ||
          !text.trim() ||
          text.length > 10000 ||
          !exactChats(parentMessageId)
        )
          return;
        const submitted = submittedSelection(userId, parentMessageId);
        if (!submitted) return;
        setReplyDraft({
          messageId,
          text,
          references: submitted.map((item) => ({ ...item })),
          recoveredFromStorage: !submittedSelections.has(JSON.stringify([userId, parentMessageId])),
        });
      },
      dismissReplyDraft: () => setReplyDraft(null),
      toggle: (reference) => {
        const key = referenceKey(reference);
        setSelectionEdited(true);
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
      remove: (reference) => {
        setSelectionEdited(true);
        setReferences((current) =>
          current.filter((item) => referenceKey(item) !== referenceKey(reference)),
        );
      },
      clear: () => {
        setSelectionEdited(true);
        setReferences([]);
      },
    }),
    [references, replyDraft, persistenceError, exactChats, userId],
  );
  return <WorkSelectionContext.Provider value={value}>{children}</WorkSelectionContext.Provider>;
}

export function useWorkSelection(): WorkSelection | null {
  return useContext(WorkSelectionContext);
}
