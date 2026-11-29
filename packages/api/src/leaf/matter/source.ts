import { createHash } from 'node:crypto';
import { parseMatterObservation, type MatterObservation } from './observation';

type MessageRow = {
  user?: string;
  tenantId?: string;
  conversationId?: string;
  messageId?: string;
  parentMessageId?: string | null;
  text?: string;
  createdAt?: Date | string;
  isCreatedByUser?: boolean;
  isUserSubmitted?: boolean;
  sender?: string;
  socialSource?: { kind?: string; agentId?: string };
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
type MatterCapturePayload = {
  source: {
    sourceInstance: string;
    conversationId: string;
    messageId: string;
    responseMessageId: string;
    sourceCreatedAt: string;
    responseCreatedAt: string;
    revision: string;
    responseRevision: string;
  };
  observation: {
    observationKey: string;
    title: string;
    intentSummary: string;
    metaScore: number;
    importanceScore: number;
    boundary: 'continue' | 'topic_change' | 'complete';
  };
  policy: { minimumScore: number; segmentIdleTimeoutHours: number };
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
  policy: { minimumScore: number; segmentIdleTimeoutHours: number };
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
  const toIsoTimestamp = (value: Date | string | undefined): string | null => {
    let date: Date | null = null;
    if (value instanceof Date) date = value;
    else if (typeof value === 'string') date = new Date(value);
    return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  };
  const sourceCreatedAt = toIsoTimestamp(source.createdAt);
  const responseCreatedAt = toIsoTimestamp(response.createdAt);
  if (
    !matches(source) ||
    !matches(response) ||
    source.messageId !== sourceMessageId ||
    response.messageId !== responseMessageId ||
    response.parentMessageId !== sourceMessageId ||
    !sourceCreatedAt ||
    !responseCreatedAt ||
    Date.parse(responseCreatedAt) < Date.parse(sourceCreatedAt) ||
    source.isCreatedByUser !== true ||
    source.isUserSubmitted === false ||
    source.sender?.startsWith('agent:') === true ||
    source.socialSource != null ||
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
    !Number.isInteger(input.policy.segmentIdleTimeoutHours) ||
    input.policy.segmentIdleTimeoutHours < 1 ||
    input.policy.segmentIdleTimeoutHours > 720
  )
    throw new Error('MATTER_POLICY_INVALID');
  if (observation.metaScore < input.policy.minimumScore) throw new Error('MATTER_CAPTURE_INVALID');
  const revision = createHash('sha256').update(source.text, 'utf8').digest('hex');
  const responseRevision = createHash('sha256')
    .update(
      response.content
        ?.filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('') ?? '',
      'utf8',
    )
    .digest('hex');
  const body = {
    source: {
      sourceInstance,
      conversationId,
      messageId: sourceMessageId,
      responseMessageId,
      sourceCreatedAt,
      responseCreatedAt,
      revision,
      responseRevision,
    },
    observation: {
      observationKey: createHash('sha256')
        .update(
          JSON.stringify([
            responseMessageId,
            revision,
            {
              title: observation.title,
              intentSummary: observation.intentSummary,
              metaScore: observation.metaScore,
              importanceScore: observation.importanceScore,
              boundary: observation.boundary,
            },
          ]),
        )
        .digest('hex'),
      title: observation.title,
      intentSummary: observation.intentSummary,
      metaScore: observation.metaScore,
      importanceScore: observation.importanceScore,
      boundary: observation.boundary,
    },
    policy: { ...input.policy },
  };
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 32768)
    throw new Error('MATTER_OBSERVATION_TOO_LARGE');
  return body;
}
