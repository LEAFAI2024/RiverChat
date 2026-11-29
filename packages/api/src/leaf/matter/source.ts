import { createHash } from 'node:crypto';
import { parseMatterObservation, type MatterObservation } from './observation';

type MessageRow = {
  user?: string;
  tenantId?: string;
  conversationId?: string;
  messageId?: string;
  parentMessageId?: string | null;
  text?: string;
  isCreatedByUser?: boolean;
  isUserSubmitted?: boolean;
  isTemporary?: boolean;
  unfinished?: boolean;
  error?: boolean;
  privacyRevision?: string;
  socialDelivery?: unknown;
  content?: Array<{
    type?: string;
    text?: string;
    tool_call?: { id?: string; name?: string; args?: string; output?: string };
  }>;
};
type MatterCaptureIssue = { issueKey: string; title: string; intentSummary: string };
type MatterCapturePayload = {
  source: {
    sourceInstance: string;
    conversationId: string;
    messageId: string;
    revision: string;
  };
  issues: MatterCaptureIssue[];
};
const hasControlCharacters = (value: string): boolean => {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

/** Rows must be freshly read under an authenticated owner's conversation and source ACL. */
export function prepareMatterCapture(input: {
  tenantId: string;
  actorId: string;
  conversationId: string;
  sourceMessageId: string;
  responseMessageId: string;
  sourceInstance: string;
  sourceProjectId: string;
  target: 'personal' | 'project';
  targetProjectId?: string;
  observation: MatterObservation;
  policy: { minimumScore: number };
  source: MessageRow;
  response: MessageRow;
}): MatterCapturePayload {
  const {
    tenantId,
    actorId,
    conversationId,
    sourceMessageId,
    responseMessageId,
    sourceInstance,
    sourceProjectId,
    source,
    response,
  } = input;
  const valueIsValid = (value: string) =>
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    !hasControlCharacters(value);
  if (
    ![
      tenantId,
      actorId,
      conversationId,
      sourceMessageId,
      responseMessageId,
      sourceInstance,
      sourceProjectId,
    ].every(valueIsValid) ||
    (input.target !== 'personal' && input.target !== 'project') ||
    (input.target === 'project' && input.targetProjectId !== sourceProjectId) ||
    (input.target === 'personal' && input.targetProjectId !== undefined)
  )
    throw new Error('MATTER_SOURCE_INVALID');
  const matches = (row: MessageRow) =>
    row.user === actorId &&
    row.tenantId === tenantId &&
    row.conversationId === conversationId &&
    row.isTemporary !== true;
  if (
    !matches(source) ||
    !matches(response) ||
    source.messageId !== sourceMessageId ||
    response.messageId !== responseMessageId ||
    response.parentMessageId !== sourceMessageId ||
    source.isCreatedByUser !== true ||
    response.isCreatedByUser !== false ||
    response.isUserSubmitted === true ||
    response.unfinished === true ||
    response.error === true ||
    source.socialDelivery !== undefined ||
    source.privacyRevision ||
    !source.text ||
    !source.text.trim()
  )
    throw new Error('MATTER_SOURCE_INVALID');
  const observation = parseMatterObservation(input.observation);
  if (!observation || observation.kind !== 'intent') throw new Error('MATTER_OBSERVATION_INVALID');
  if (
    !Number.isInteger(input.policy.minimumScore) ||
    input.policy.minimumScore < 1 ||
    input.policy.minimumScore > 5 ||
    observation.score < input.policy.minimumScore
  )
    throw new Error('MATTER_POLICY_INVALID');
  const revision = createHash('sha256').update(source.text, 'utf8').digest('hex');
  const issueKey = createHash('sha256')
    .update(JSON.stringify([responseMessageId, revision, observation]))
    .digest('hex');
  const body = {
    source: { sourceInstance, conversationId, messageId: sourceMessageId, revision },
    issues: [
      {
        issueKey,
        title: observation.title,
        intentSummary: observation.intentSummary,
      },
    ],
  };
  return body;
}
