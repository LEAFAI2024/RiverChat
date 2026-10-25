import { z } from 'zod';
import { ContentTypes, parseLeafWorkDraft } from 'librechat-data-provider';
import type { TMessage, LeafWorkDraftTarget, LeafWorkDraftFields } from 'librechat-data-provider';

export type DraftTarget = LeafWorkDraftTarget;
export type WorkDraft = { messageId: string; fields: LeafWorkDraftFields };
const result = z
  .object({
    success: z.literal(true),
    submitted: z.literal(false),
    reviewRequired: z.literal(true),
    proposal: z.unknown(),
  })
  .strict();

/** Only completed model tool results on the active branch may offer an unsubmitted proposal. */
export function findWorkDraft(messages: TMessage[], selected: DraftTarget): WorkDraft | null {
  const message = messages.at(-1);
  if (
    !message ||
    message.isCreatedByUser !== false ||
    message.isUserSubmitted === true ||
    message.unfinished ||
    message.error ||
    message.userSubmittedPaths?.length ||
    message.userSubmittedMessageFieldPaths?.length
  )
    return null;
  const proposals: LeafWorkDraftFields[] = [];
  for (const part of message.content ?? []) {
    if (!part || typeof part !== 'object') return null;
    if (part.type !== ContentTypes.TOOL_CALL) continue;
    const call = part.tool_call;
    if (!call || typeof call !== 'object') return null;
    if (
      !('name' in call) ||
      call.name !== 'leaf_prepare_work_update' ||
      !('output' in call) ||
      typeof call.output !== 'string'
    )
      continue;
    let body: unknown;
    try {
      body = JSON.parse(call.output);
    } catch {
      return null;
    }
    const parsed = result.safeParse(body);
    if (!parsed.success) return null;
    const draft = parseLeafWorkDraft(parsed.data.proposal);
    if (!draft) return null;
    if (
      draft.target.kind !== selected.kind ||
      draft.target.groupId !== selected.groupId ||
      draft.target.id !== selected.id ||
      (draft.target.kind === 'subtask' &&
        (selected.kind !== 'subtask' || draft.target.taskId !== selected.taskId))
    )
      continue;
    proposals.push(draft.fields);
  }
  return proposals.length === 1 ? { messageId: message.messageId, fields: proposals[0] } : null;
}
