import { v5 as uuidv5 } from 'uuid';
import type { TAgentQueuedTurnReceipt } from 'librechat-data-provider';
import type { FilterQuery, Model } from 'mongoose';
import type {
  AgentQueuedTurnWorkspaceHandoff,
  IAgentQueuedTurn,
  IAgentQueuedTurnDocument,
} from '~/types/queuedTurn';
import type { ITodoDocument } from '~/types/todo';
import type { IConversation } from '~/types';
import { buildRetentionVisibilityFilter } from '~/utils/retention';
import { runAsSystem } from '~/config/tenantContext';

export interface WorkspaceScope {
  userId: string;
  /** Omitted means the tenant field must be absent, never all tenants. */
  tenantId?: string;
}

/** Metadata only: no messages, provider settings, checkpoints or database identifiers. */
export interface WorkspaceConversation {
  conversationId: string;
  title: string;
  /** A conversation without a description has empty text and revision zero. */
  description: string;
  descriptionRevision: number;
  agentId?: string;
  projectId?: string;
  isMaster: boolean;
  lastResponseMessageId?: string;
}

export interface WorkspaceListOptions {
  cursor?: string;
  search?: string;
  /** Default 25; at most 100 records per page. */
  limit?: number;
  allowedConversationIds?: string[];
}

export interface WorkspaceConversationPage {
  items: WorkspaceConversation[];
  nextCursor?: string;
}

export type WorkspaceDescriptionResult =
  | { status: 'updated'; conversation: WorkspaceConversation }
  | { status: 'not_found' }
  | { status: 'conflict' };

export type WorkspaceHandoff = AgentQueuedTurnWorkspaceHandoff;

export interface WorkspaceMethods {
  getWorkspaceDispatchReceipt(
    scope: WorkspaceScope,
    conversationId: string,
    clientRequestId: string,
  ): Promise<{ receipt: TAgentQueuedTurnReceipt; workspaceHandoff: WorkspaceHandoff } | null>;
  reserveWorkspaceAdmission(
    scope: WorkspaceScope,
    input: {
      conversationId: string;
      queuedTurnId: string;
      claimId: string;
      descriptionRevision: number;
    },
  ): Promise<boolean>;
  /** Trusted admission lookup only; the binding comes from the stored claimed turn. */
  getWorkspaceHandoff(
    scope: WorkspaceScope,
    input: {
      queuedTurnId: string;
      conversationId: string;
      claimId: string;
      claimBy: string;
      admissionId: string;
    },
  ): Promise<WorkspaceHandoff | null>;
  ensureMasterConversation(
    scope: WorkspaceScope,
    input: { agentId: string; title: string },
  ): Promise<WorkspaceConversation>;
  getWorkspaceConversation(
    scope: WorkspaceScope,
    id: string,
  ): Promise<WorkspaceConversation | null>;
  listWorkspaceConversations(
    scope: WorkspaceScope,
    options?: WorkspaceListOptions,
  ): Promise<WorkspaceConversationPage>;
  updateWorkspaceDescription(
    scope: WorkspaceScope,
    id: string,
    description: string,
    expectedRevision: number,
  ): Promise<WorkspaceDescriptionResult>;
}

type WorkspaceRecord = Pick<
  IConversation,
  | 'conversationId'
  | 'title'
  | 'workspaceDescription'
  | 'workspaceDescriptionRevision'
  | 'agent_id'
  | 'chatProjectId'
  | 'workspaceRole'
  | 'lastResponseMessageId'
>;

const projection = {
  _id: 0,
  conversationId: 1,
  title: 1,
  workspaceDescription: 1,
  workspaceDescriptionRevision: 1,
  agent_id: 1,
  chatProjectId: 1,
  workspaceRole: 1,
};

/** ObjectId principals use Mongo's canonical hex spelling; synthetic ids remain case-sensitive. */
export function normalizeWorkspaceUserId(userId: string): string {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new Error('WORKSPACE_SCOPE_INVALID');
  }
  return /^[a-f\d]{24}$/i.test(userId) ? userId.toLowerCase() : userId;
}

function canonicalScope(scope: WorkspaceScope): WorkspaceScope {
  const userId = normalizeWorkspaceUserId(scope.userId);
  if (
    scope.tenantId !== undefined &&
    (typeof scope.tenantId !== 'string' || scope.tenantId.trim() === '')
  ) {
    throw new Error('WORKSPACE_SCOPE_INVALID');
  }
  return { userId, ...(scope.tenantId !== undefined && { tenantId: scope.tenantId }) };
}

/** Computes the reserved root identity without accessing storage or ambient tenant state.
 * Matching this id is only a lookup hint; callers must verify the stored role and agent. */
export function workspaceMasterConversationId(scope: WorkspaceScope): string {
  scope = canonicalScope(scope);
  // JSON tuple prevents tenant/user delimiter collisions. UUID v5 fixes the version bits.
  return uuidv5(
    JSON.stringify(['librechat.workspace.master.v1', scope.tenantId ?? null, scope.userId]),
    uuidv5.URL,
  );
}

function ownerFilter(scope: WorkspaceScope): {
  user: string;
  tenantId: string | { $exists: false };
} {
  scope = canonicalScope(scope);
  return {
    user: scope.userId,
    tenantId: scope.tenantId === undefined ? { $exists: false } : scope.tenantId,
  };
}

function visibleFilter(
  scope: WorkspaceScope,
): FilterQuery<IConversation> & { $and: FilterQuery<IConversation>[] } {
  return {
    ...ownerFilter(scope),
    isTemporary: { $ne: true },
    isArchived: { $ne: true },
    subagentThread: { $exists: false },
    agentEventBinding: { $exists: false },
    agentEventActor: { $exists: false },
    $and: [buildRetentionVisibilityFilter<IConversation>()],
  };
}

function toConversation(record: WorkspaceRecord): WorkspaceConversation {
  if (typeof record.title !== 'string') {
    throw new Error('WORKSPACE_TITLE_MISSING');
  }
  return {
    conversationId: record.conversationId,
    title: record.title,
    description: record.workspaceDescription ?? '',
    descriptionRevision: record.workspaceDescriptionRevision ?? 0,
    ...(record.agent_id != null && { agentId: record.agent_id }),
    ...(record.chatProjectId != null && { projectId: record.chatProjectId }),
    isMaster: record.workspaceRole === 'master',
    ...(record.lastResponseMessageId != null && {
      lastResponseMessageId: record.lastResponseMessageId,
    }),
  };
}

function toHandoff(handoff: WorkspaceHandoff): WorkspaceHandoff {
  return {
    sourceConversationId: handoff.sourceConversationId,
    sourceAgentId: handoff.sourceAgentId,
    descriptionRevision: handoff.descriptionRevision,
    ...(handoff.leafSessionHash !== undefined && { leafSessionHash: handoff.leafSessionHash }),
    ...(handoff.todo !== undefined && {
      todo: {
        id: handoff.todo.id,
        occurrenceId: handoff.todo.occurrenceId,
      },
    }),
  };
}

/** Whitelist the existing queued HTTP receipt fields; internal provenance never enters this view. */
function dispatchReceipt(turn: IAgentQueuedTurn): TAgentQueuedTurnReceipt {
  if (
    turn.status === 'reserving' ||
    turn.sequence == null ||
    turn.createdAt == null ||
    turn._id == null
  ) {
    throw new Error('WORKSPACE_DISPATCH_NOT_READY');
  }
  return {
    queuedTurnId: turn._id.toString(),
    conversationId: turn.conversationId,
    parentMessageId: turn.parentMessageId,
    clientRequestId: turn.clientRequestId,
    text: turn.text,
    ...(turn.files != null && { files: turn.files }),
    ...(turn.quotes != null && { quotes: turn.quotes }),
    ...(turn.manualSkills != null && { manualSkills: turn.manualSkills }),
    ...(turn.codeApprovalMode != null && { codeApprovalMode: turn.codeApprovalMode }),
    ...(turn.reasoningOverride != null && { reasoningOverride: turn.reasoningOverride }),
    priority: turn.priority,
    ...(turn.expectedPredecessorCreatedAt != null && {
      expectedPredecessorCreatedAt: turn.expectedPredecessorCreatedAt,
    }),
    ...(turn.terminalReceipt?.outcome === 'admitted' &&
      turn.terminalReceipt.effectivePredecessorCreatedAt != null && {
        effectivePredecessorCreatedAt: turn.terminalReceipt.effectivePredecessorCreatedAt,
      }),
    ...(turn.terminalReceipt?.outcome === 'admitted' &&
      turn.terminalReceipt.rootPredecessor === true && { rootPredecessor: true as const }),
    status: turn.status,
    revision: turn.sequence,
    createdAt: turn.createdAt.toISOString(),
    updatedAt: (turn.updatedAt ?? turn.createdAt).toISOString(),
    ...(turn.terminalReceipt?.failure != null && {
      failure: {
        code: turn.terminalReceipt.failure.code,
        message: turn.terminalReceipt.failure.message,
      },
    }),
  };
}

function descriptionRevisionFilter(revision: number): FilterQuery<IConversation> {
  return revision === 0
    ? { $or: [{ workspaceDescriptionRevision: 0 }, { workspaceDescriptionRevision: null }] }
    : { workspaceDescriptionRevision: revision };
}

function validIdentity(value: string, maxLength: number): boolean {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength;
}

type AdmissionProof = NonNullable<IConversation['workspaceAdmission']>;

function admissionProofFilter(proof: AdmissionProof | undefined): FilterQuery<IConversation> {
  if (proof == null) return { workspaceAdmission: null };
  return {
    'workspaceAdmission.queuedTurnId': proof.queuedTurnId,
    'workspaceAdmission.claimId': proof.claimId,
    'workspaceAdmission.descriptionRevision': proof.descriptionRevision,
  };
}

function sameAdmissionProof(actual: AdmissionProof | undefined, expected: AdmissionProof): boolean {
  return (
    actual?.queuedTurnId === expected.queuedTurnId &&
    actual.claimId === expected.claimId &&
    actual.descriptionRevision === expected.descriptionRevision
  );
}

export function createWorkspaceMethods(mongoose: typeof import('mongoose')): WorkspaceMethods {
  const Conversation = mongoose.models.Conversation as Model<IConversation>;

  async function verifyTodoOutbox(
    scope: WorkspaceScope,
    queuedTurnId: string,
    conversationId: string,
    turn: Pick<
      IAgentQueuedTurn,
      'workspaceHandoff' | 'clientRequestId' | 'agentId' | 'parentMessageId'
    >,
  ): Promise<boolean> {
    const handoff = turn.workspaceHandoff;
    if (!handoff?.todo) return true;
    const Todo = mongoose.models.Todo as Model<ITodoDocument> | undefined;
    if (!Todo) throw new Error('TODO_WAKE_STORE_UNAVAILABLE');
    const proof = await runAsSystem(async () =>
      Todo.exists({
        ...ownerFilter(scope),
        id: handoff.todo!.id,
        status: { $in: ['running', 'waiting'] },
        'execution.channel': 'chat',
        'execution.leafSessionHash':
          handoff.leafSessionHash === undefined ? { $exists: false } : handoff.leafSessionHash,
        'wakeOccurrence.id': handoff.todo!.occurrenceId,
        'wakeOccurrence.phase': { $in: ['reserved', 'queued', 'admitted', 'waiting'] },
        'wakeOccurrence.clientRequestId': turn.clientRequestId,
        'wakeOccurrence.conversationId': conversationId,
        'wakeOccurrence.agentId': turn.agentId,
        'wakeOccurrence.parentMessageId': turn.parentMessageId,
        'wakeOccurrence.descriptionRevision': handoff.descriptionRevision,
        $or: [
          { 'wakeOccurrence.queuedTurnId': { $exists: false } },
          { 'wakeOccurrence.queuedTurnId': queuedTurnId },
        ],
      }),
    );
    return proof !== null;
  }

  async function getWorkspaceDispatchReceipt(
    scope: WorkspaceScope,
    conversationId: string,
    clientRequestId: string,
  ): Promise<{ receipt: TAgentQueuedTurnReceipt; workspaceHandoff: WorkspaceHandoff } | null> {
    const owner = ownerFilter(scope);
    if (
      !mongoose.isObjectIdOrHexString(scope.userId) ||
      !validIdentity(conversationId, 256) ||
      !validIdentity(clientRequestId, 128)
    )
      return null;
    const QueuedTurn = mongoose.models.AgentQueuedTurn as Model<IAgentQueuedTurnDocument>;
    // Queue storage has identity-tenant middleware. Trusted lookups use an exact native
    // owner/tenant predicate instead of intersecting the browser's identity tenant.
    const turn = await runAsSystem(async () =>
      QueuedTurn.findOne({
        ...owner,
        user: new mongoose.Types.ObjectId(owner.user),
        conversationId,
        clientRequestId,
        workspaceHandoff: { $exists: true, $ne: null },
      }).lean<IAgentQueuedTurn>(),
    );
    if (turn?.workspaceHandoff == null) return null;
    return { receipt: dispatchReceipt(turn), workspaceHandoff: toHandoff(turn.workspaceHandoff) };
  }

  async function reserveWorkspaceAdmission(
    scope: WorkspaceScope,
    input: {
      conversationId: string;
      queuedTurnId: string;
      claimId: string;
      descriptionRevision: number;
    },
  ): Promise<boolean> {
    const visible = visibleFilter(scope);
    if (
      !Number.isSafeInteger(input.descriptionRevision) ||
      input.descriptionRevision < 0 ||
      !validIdentity(input.conversationId, 256) ||
      !validIdentity(input.queuedTurnId, 128) ||
      !mongoose.isObjectIdOrHexString(input.queuedTurnId) ||
      !validIdentity(input.claimId, 128)
    ) {
      throw new Error('WORKSPACE_ADMISSION_INPUT_INVALID');
    }
    if (!mongoose.isObjectIdOrHexString(scope.userId)) return false;
    const owner = ownerFilter(scope);
    const QueuedTurn = mongoose.models.AgentQueuedTurn as Model<IAgentQueuedTurnDocument>;
    const proof = {
      queuedTurnId: input.queuedTurnId,
      claimId: input.claimId,
      descriptionRevision: input.descriptionRevision,
    };
    // Read proof before checking the queue claim: an expired worker cannot observe a newer
    // proof and then overwrite it using an earlier claim check. The write compares that
    // exact snapshot. One comparison retry covers an overlapping old/new claim or duplicate
    // worker; queue admission must still fence the claim before any provider access.
    for (let comparison = 0; comparison < 2; comparison++) {
      const current = await Conversation.findOne({
        ...visible,
        conversationId: input.conversationId,
      })
        .select('workspaceDescriptionRevision +workspaceAdmission')
        .lean<Pick<IConversation, 'workspaceDescriptionRevision' | 'workspaceAdmission'>>();
      if (
        current == null ||
        ((current.workspaceDescriptionRevision ?? 0) !== input.descriptionRevision &&
          !sameAdmissionProof(current.workspaceAdmission, proof))
      )
        return false;
      const activeClaim = await runAsSystem(async () =>
        QueuedTurn.findOne({
          ...owner,
          user: new mongoose.Types.ObjectId(owner.user),
          _id: input.queuedTurnId,
          conversationId: input.conversationId,
          claimId: input.claimId,
          status: 'claimed',
          admissionSlot: true,
          'workspaceHandoff.descriptionRevision': input.descriptionRevision,
        })
          .select('workspaceHandoff clientRequestId agentId parentMessageId')
          .lean<
            Pick<
              IAgentQueuedTurn,
              'workspaceHandoff' | 'clientRequestId' | 'agentId' | 'parentMessageId'
            >
          >(),
      );
      if (
        activeClaim &&
        !(await verifyTodoOutbox(scope, input.queuedTurnId, input.conversationId, activeClaim))
      )
        return false;
      if (activeClaim == null) return false;
      const conversation = await Conversation.findOneAndUpdate(
        {
          ...visibleFilter(scope),
          conversationId: input.conversationId,
          ...admissionProofFilter(current.workspaceAdmission),
          $or: [descriptionRevisionFilter(input.descriptionRevision), admissionProofFilter(proof)],
        },
        { $set: { workspaceAdmission: proof } },
        { new: true, timestamps: false, runValidators: true, projection: { _id: 1 } },
      ).lean<Pick<IConversation, '_id'>>();
      if (conversation != null) return true;
    }
    return false;
  }

  async function getWorkspaceHandoff(
    scope: WorkspaceScope,
    input: {
      queuedTurnId: string;
      conversationId: string;
      claimId: string;
      claimBy: string;
      admissionId: string;
    },
  ): Promise<WorkspaceHandoff | null> {
    const owner = ownerFilter(scope);
    if (
      !mongoose.isObjectIdOrHexString(scope.userId) ||
      !mongoose.isObjectIdOrHexString(input.queuedTurnId) ||
      !validIdentity(input.conversationId, 256) ||
      !validIdentity(input.claimId, 128) ||
      !validIdentity(input.claimBy, 256) ||
      !validIdentity(input.admissionId, 128)
    ) {
      return null;
    }
    const QueuedTurn = mongoose.models.AgentQueuedTurn as Model<IAgentQueuedTurnDocument>;
    const turn = await runAsSystem(async () =>
      QueuedTurn.findOne({
        ...owner,
        user: new mongoose.Types.ObjectId(owner.user),
        _id: input.queuedTurnId,
        conversationId: input.conversationId,
        claimId: input.claimId,
        claimBy: input.claimBy,
        admissionId: input.admissionId,
        admissionStartedAt: { $type: 'date' },
        admissionSlot: true,
        status: 'claimed',
      })
        .select('workspaceHandoff clientRequestId agentId parentMessageId')
        .lean<
          Pick<
            IAgentQueuedTurnDocument,
            'workspaceHandoff' | 'clientRequestId' | 'agentId' | 'parentMessageId'
          >
        >(),
    );
    if (turn?.workspaceHandoff == null) return null;
    const handoff = turn.workspaceHandoff;
    if (!(await verifyTodoOutbox(scope, input.queuedTurnId, input.conversationId, turn)))
      return null;
    const proof = await runAsSystem(async () =>
      Conversation.exists({
        ...owner,
        conversationId: input.conversationId,
        'workspaceAdmission.queuedTurnId': input.queuedTurnId,
        'workspaceAdmission.claimId': input.claimId,
        'workspaceAdmission.descriptionRevision': handoff.descriptionRevision,
      }),
    );
    return proof ? toHandoff(handoff) : null;
  }

  async function ensureMasterConversation(
    scope: WorkspaceScope,
    input: { agentId: string; title: string },
  ): Promise<WorkspaceConversation> {
    scope = canonicalScope(scope);
    const visibility = visibleFilter(scope);
    if (
      typeof input.agentId !== 'string' ||
      input.agentId.trim() === '' ||
      typeof input.title !== 'string' ||
      input.title.trim() === ''
    ) {
      throw new Error('WORKSPACE_MASTER_INPUT_INVALID');
    }
    const conversationId = workspaceMasterConversationId(scope);
    const filter = { ...visibility, conversationId, workspaceRole: 'master' };
    try {
      const record = await Conversation.findOneAndUpdate(
        filter,
        {
          $setOnInsert: {
            conversationId,
            user: scope.userId,
            ...(scope.tenantId !== undefined && { tenantId: scope.tenantId }),
            workspaceRole: 'master',
            endpoint: 'agents',
            agent_id: input.agentId,
            title: input.title,
            isTemporary: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { upsert: true, new: true, projection, timestamps: false },
      ).lean<WorkspaceRecord>();
      if (!record) {
        throw new Error('WORKSPACE_MASTER_UPSERT_FAILED');
      }
      return toConversation(record);
    } catch (error) {
      if (!(error instanceof mongoose.mongo.MongoServerError) || error.code !== 11000) {
        throw error;
      }
      // Retry the same identity after a competing insert; never mint another room.
      const record = await Conversation.findOne(filter, projection).lean<WorkspaceRecord>();
      if (!record) {
        throw error;
      }
      return toConversation(record);
    }
  }

  async function getWorkspaceConversation(
    scope: WorkspaceScope,
    id: string,
  ): Promise<WorkspaceConversation | null> {
    const record = await Conversation.findOne(
      { ...visibleFilter(scope), conversationId: id },
      { ...projection, lastResponseMessageId: 1 },
    ).lean<WorkspaceRecord>();
    return record ? toConversation(record) : null;
  }

  async function listWorkspaceConversations(
    scope: WorkspaceScope,
    options: WorkspaceListOptions = {},
  ): Promise<WorkspaceConversationPage> {
    const filter = visibleFilter(scope);
    const limit = options.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('WORKSPACE_LIMIT_INVALID');
    }
    const pageSize = Math.min(limit, 100);
    if (options.allowedConversationIds !== undefined) {
      if (options.allowedConversationIds.length === 0) return { items: [] };
      filter.$and.push({ conversationId: { $in: options.allowedConversationIds } });
    }
    // Conversation ids form a stable keyset, unaffected by title/description edits.
    if (options.cursor !== undefined) {
      if (options.cursor.length === 0 || options.cursor.length > 128) {
        throw new Error('WORKSPACE_CURSOR_INVALID');
      }
      filter.conversationId = { $gt: options.cursor };
    }
    if (options.search !== undefined && options.search !== '') {
      if (options.search.length > 256) {
        throw new Error('WORKSPACE_SEARCH_INVALID');
      }
      const literal = options.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { title: { $regex: literal, $options: 'i' } },
        { workspaceDescription: { $regex: literal, $options: 'i' } },
      ];
    }
    const records = await Conversation.find(filter, projection)
      .sort({ conversationId: 1 })
      .limit(pageSize + 1)
      .lean<WorkspaceRecord[]>();
    const hasNext = records.length > pageSize;
    if (hasNext) records.pop();
    return {
      items: records.map(toConversation),
      ...(hasNext && { nextCursor: records[records.length - 1].conversationId }),
    };
  }

  async function updateWorkspaceDescription(
    scope: WorkspaceScope,
    id: string,
    description: string,
    expectedRevision: number,
  ): Promise<WorkspaceDescriptionResult> {
    const filter = { ...visibleFilter(scope), conversationId: id };
    if (
      typeof description !== 'string' ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 ||
      expectedRevision === Number.MAX_SAFE_INTEGER
    ) {
      throw new Error('WORKSPACE_DESCRIPTION_INPUT_INVALID');
    }
    const revisionFilter = descriptionRevisionFilter(expectedRevision);
    const record = await Conversation.findOneAndUpdate(
      { ...filter, ...revisionFilter },
      {
        $set: {
          workspaceDescription: description,
          workspaceDescriptionRevision: expectedRevision + 1,
        },
      },
      { new: true, projection, timestamps: false },
    ).lean<WorkspaceRecord>();
    if (record) return { status: 'updated', conversation: toConversation(record) };
    const exists = await Conversation.exists(filter);
    return { status: exists ? 'conflict' : 'not_found' };
  }

  return {
    getWorkspaceDispatchReceipt,
    reserveWorkspaceAdmission,
    getWorkspaceHandoff,
    ensureMasterConversation,
    getWorkspaceConversation,
    listWorkspaceConversations,
    updateWorkspaceDescription,
  };
}
