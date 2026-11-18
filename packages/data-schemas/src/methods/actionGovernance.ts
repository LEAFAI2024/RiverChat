import { Types } from 'mongoose';
import {
  actionLogItemSchema,
  actionPolicySchema,
  actionPolicyInputSchema,
} from 'librechat-data-provider';
import type {
  ActionGovernanceMethods,
  ActionLogItem,
  ActionPolicy,
  ActionPolicyHistoryItem,
} from 'librechat-data-provider';
import type {
  ActionLogRecord,
  ActionPolicyRecord,
  ActionIdentityRecord,
} from '../types/actionGovernance';
import { createActionLogModel, createActionIdentityModel } from '../models/actionLog';
import { getTenantId, SYSTEM_TENANT_ID } from '../config/tenantContext';
import { createActionPolicyModel } from '../models/actionPolicy';

export class ActionGovernanceError extends Error {
  constructor(
    readonly code:
      | 'ACTION_GOVERNANCE_SCOPE_INVALID'
      | 'ACTION_LOG_EVENT_INVALID'
      | 'ACTION_LOG_EVENT_CONFLICT'
      | 'ACTION_LOG_OUTCOME_CONFLICT'
      | 'ACTION_LOG_INSTRUCTION_MISSING'
      | 'ACTION_LOG_SOURCE_CONFLICT'
      | 'ACTION_LOG_REPORT_OUTCOME_INVALID'
      | 'ACTION_LOG_CURSOR_INVALID'
      | 'ACTION_POLICY_INVALID'
      | 'ACTION_POLICY_VERSION_CONFLICT'
      | 'ACTION_GOVERNANCE_RECORD_INVALID',
  ) {
    super(code);
    this.name = 'ActionGovernanceError';
  }
}
export class ActionPolicyVersionConflictError extends ActionGovernanceError {
  constructor() {
    super('ACTION_POLICY_VERSION_CONFLICT');
    this.name = 'ActionPolicyVersionConflictError';
  }
}
const text = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');
function scope(tenantId: string, userId?: string): void {
  const current = getTenantId();
  if (
    !text(tenantId) ||
    tenantId === SYSTEM_TENANT_ID ||
    (current && current !== SYSTEM_TENANT_ID && current !== tenantId) ||
    (userId !== undefined && (!text(userId) || !Types.ObjectId.isValid(userId)))
  )
    throw new ActionGovernanceError('ACTION_GOVERNANCE_SCOPE_INVALID');
}
function ownerScope(tenantId: string, userId: string): void {
  scope(tenantId);
  if (!text(userId) || !Types.ObjectId.isValid(userId))
    throw new ActionGovernanceError('ACTION_GOVERNANCE_SCOPE_INVALID');
}
const duplicate = (error: unknown): boolean =>
  !!error && typeof error === 'object' && 'code' in error && error.code === 11000;
function storedJson(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    throw new ActionGovernanceError('ACTION_GOVERNANCE_RECORD_INVALID');
  }
}
const definitive = (item: ActionLogItem): boolean =>
  ['action_completed', 'action_failed', 'action_cancelled'].includes(item.eventType) ||
  (item.eventType === 'action_blocked' && item.status === 'blocked');
const sourceKeyFor = (item: ActionLogItem): string =>
  JSON.stringify(
    item.sourceKind === 'message'
      ? ['message', item.conversationId, item.instructionMessageId]
      : ['whatsapp_request', item.accountId, item.clientRequestId],
  );

function event(row: ActionLogRecord): ActionLogItem {
  const parsed = actionLogItemSchema.safeParse(storedJson(row.payload));
  if (
    !parsed.success ||
    parsed.data.eventId !== row.eventId ||
    parsed.data.actionId !== row.actionId ||
    parsed.data.instructionId !== row.instructionId ||
    parsed.data.eventType !== row.eventType ||
    (row.status !== undefined && parsed.data.status !== row.status) ||
    parsed.data.attempt !== row.attempt ||
    sourceKeyFor(parsed.data) !== row.sourceKey ||
    row.createdAt.getTime() !== Date.parse(parsed.data.createdAt) ||
    parsed.data.projectId !== row.projectId ||
    parsed.data.groupId !== row.groupId
  )
    throw new ActionGovernanceError('ACTION_GOVERNANCE_RECORD_INVALID');
  return parsed.data;
}
const sameSource = (a: ActionLogItem, b: ActionLogItem): boolean =>
  a.instructionId === b.instructionId &&
  a.sourceKind === b.sourceKind &&
  a.conversationId === b.conversationId &&
  a.instructionMessageId === b.instructionMessageId &&
  a.accountId === b.accountId &&
  a.clientRequestId === b.clientRequestId &&
  a.projectId === b.projectId &&
  a.groupId === b.groupId;
function policy(row: ActionPolicyRecord): ActionPolicy {
  const parsed = actionPolicySchema.safeParse(storedJson(row.payload));
  if (
    !parsed.success ||
    parsed.data.scopeType !== row.scopeType ||
    parsed.data.scopeId !== row.scopeId ||
    parsed.data.version !== row.version ||
    parsed.data.updatedBy !== row.updatedBy ||
    parsed.data.updatedAt !== row.updatedAt.toISOString()
  )
    throw new ActionGovernanceError('ACTION_GOVERNANCE_RECORD_INVALID');
  return parsed.data;
}

/** This factory receives the app connection. Its methods require a verified tenant/owner scope. */
export function createActionGovernanceMethods(
  mongoose: typeof import('mongoose'),
): ActionGovernanceMethods {
  const logs = createActionLogModel(mongoose),
    policies = createActionPolicyModel(mongoose);
  const identities = createActionIdentityModel(mongoose);
  let indexReadiness: Promise<void> | undefined;
  async function ensureIndexes(): Promise<void> {
    if (!indexReadiness)
      indexReadiness = Promise.all([
        logs.createIndexes(),
        policies.createIndexes(),
        identities.createIndexes(),
      ]).then(() => undefined);
    const pending = indexReadiness;
    try {
      await pending;
    } catch (error) {
      if (indexReadiness === pending) indexReadiness = undefined;
      throw error;
    }
  }

  const latest = async (
    tenantId: string,
    scopes?: readonly { scopeType: string; scopeId: string }[],
  ) => {
    const rows = await policies
      .aggregate<ActionPolicyRecord>([
        { $match: { tenantId, ...(scopes ? { $or: [...scopes] } : {}) } },
        { $sort: { version: -1 } },
        {
          $group: {
            _id: { scopeType: '$scopeType', scopeId: '$scopeId' },
            record: { $first: '$$ROOT' },
          },
        },
        { $replaceRoot: { newRoot: '$record' } },
      ])
      .exec();
    return rows.map(policy);
  };
  async function appendActionLogEvent(
    params: Parameters<ActionGovernanceMethods['appendActionLogEvent']>[0],
  ): Promise<ActionLogItem> {
    ownerScope(params.tenantId, params.userId);
    const parsed = actionLogItemSchema.safeParse(params.event);
    if (!parsed.success) throw new ActionGovernanceError('ACTION_LOG_EVENT_INVALID');
    const item = parsed.data;
    await ensureIndexes();
    const filter = { tenantId: params.tenantId, user: params.userId };
    const payload = JSON.stringify(item);
    const sourceKey = sourceKeyFor(item);
    const existing = await logs
      .findOne({ ...filter, eventId: item.eventId })
      .lean()
      .exec();
    if (existing && existing.payload !== payload)
      throw new ActionGovernanceError('ACTION_LOG_EVENT_CONFLICT');
    if (item.eventType === 'instruction') {
      if (item.actorId !== params.userId)
        throw new ActionGovernanceError('ACTION_LOG_SOURCE_CONFLICT');
    } else {
      const original = await logs
        .findOne({
          ...filter,
          instructionId: item.instructionId,
          eventType: 'instruction',
          sourceKey,
        })
        .lean()
        .exec();
      if (!original) throw new ActionGovernanceError('ACTION_LOG_INSTRUCTION_MISSING');
      if (!sameSource(event(original), item))
        throw new ActionGovernanceError('ACTION_LOG_SOURCE_CONFLICT');
      if (item.eventType === 'report_recorded') {
        const outcomeType = {
          completed: 'action_completed',
          failed: 'action_failed',
          blocked: 'action_blocked',
          cancelled: 'action_cancelled',
          unconfirmed: 'action_unconfirmed',
        };
        const terminals = await logs
          .find({
            ...filter,
            actionId: item.actionId,
            eventType: outcomeType[item.reportedOutcome!],
            attempt: item.attempt,
          })
          .lean()
          .exec();
        const matching = terminals.some((row) => {
          const terminal = event(row);
          return (
            terminal.attempt === item.attempt &&
            sameSource(terminal, item) &&
            (item.reportedOutcome !== 'blocked' || terminal.status === 'blocked')
          );
        });
        if (!matching) throw new ActionGovernanceError('ACTION_LOG_REPORT_OUTCOME_INVALID');
      }
    }
    const history = await logs
      .find({ ...filter, actionId: item.actionId })
      .lean()
      .exec();
    if (history.some((row) => !sameSource(event(row), item)))
      throw new ActionGovernanceError('ACTION_LOG_SOURCE_CONFLICT');
    if (
      definitive(item) &&
      history.some((row) => {
        const prior = event(row);
        return (
          prior.attempt === item.attempt && definitive(prior) && prior.eventId !== item.eventId
        );
      })
    )
      throw new ActionGovernanceError('ACTION_LOG_OUTCOME_CONFLICT');
    const identityFilter = { ...filter, actionId: item.actionId };
    const expectedIdentity = {
      ...identityFilter,
      instructionId: item.instructionId,
      sourceKey,
      projectId: item.projectId,
      groupId: item.groupId,
    };
    let binding: ActionIdentityRecord | null;
    try {
      binding = await identities
        .findOneAndUpdate(
          identityFilter,
          { $setOnInsert: expectedIdentity },
          { upsert: true, new: true, runValidators: true },
        )
        .lean()
        .exec();
    } catch (error) {
      if (!duplicate(error)) throw error;
      binding = await identities.findOne(identityFilter).lean().exec();
      if (!binding) throw error;
    }
    if (
      !binding ||
      binding.sourceKey !== sourceKey ||
      binding.instructionId !== item.instructionId ||
      binding.projectId !== item.projectId ||
      binding.groupId !== item.groupId
    )
      throw new ActionGovernanceError('ACTION_LOG_SOURCE_CONFLICT');
    if (existing) return event(existing);
    try {
      return event(
        await logs.create({
          ...filter,
          eventId: item.eventId,
          actionId: item.actionId,
          instructionId: item.instructionId,
          eventType: item.eventType,
          status: item.status,
          sourceKey,
          attempt: item.attempt,
          projectId: item.projectId,
          groupId: item.groupId,
          payload,
          createdAt: new Date(item.createdAt),
        }),
      );
    } catch (error) {
      if (!duplicate(error)) throw error;
      const found = await logs
        .findOne({ ...filter, eventId: item.eventId })
        .lean()
        .exec();
      if (!found)
        throw new ActionGovernanceError(
          definitive(item) ? 'ACTION_LOG_OUTCOME_CONFLICT' : 'ACTION_LOG_EVENT_CONFLICT',
        );
      if (found.payload !== payload) throw new ActionGovernanceError('ACTION_LOG_EVENT_CONFLICT');
      return event(found);
    }
  }
  async function listActionLogEvents(
    params: Parameters<ActionGovernanceMethods['listActionLogEvents']>[0],
  ) {
    ownerScope(params.tenantId, params.userId);
    if (
      [params.groupId, params.projectId, params.actionId].some(
        (value) => value !== undefined && !text(value),
      )
    )
      throw new ActionGovernanceError('ACTION_GOVERNANCE_SCOPE_INVALID');
    const authorized = params.authorizedProjectIds;
    if (
      authorized !== undefined &&
      (!Array.isArray(authorized) || authorized.some((id) => !text(id)))
    )
      throw new ActionGovernanceError('ACTION_GOVERNANCE_SCOPE_INVALID');
    if (
      authorized !== undefined &&
      (authorized.length === 0 ||
        (params.projectId !== undefined && !authorized.includes(params.projectId)) ||
        (params.groupId !== undefined && !authorized.includes(params.groupId)))
    )
      return { items: [] };
    const limit = params.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ActionGovernanceError('ACTION_LOG_CURSOR_INVALID');
    if (params.cursor !== undefined && !Types.ObjectId.isValid(params.cursor))
      throw new ActionGovernanceError('ACTION_LOG_CURSOR_INVALID');
    const rows = await logs
      .find({
        tenantId: params.tenantId,
        user: params.userId,
        ...(authorized !== undefined
          ? { projectId: { $in: params.projectId ? [params.projectId] : [...authorized] } }
          : {}),
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(authorized === undefined && params.projectId ? { projectId: params.projectId } : {}),
        ...(params.actionId ? { actionId: params.actionId } : {}),
        ...(params.cursor ? { _id: { $lt: new Types.ObjectId(params.cursor) } } : {}),
      })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean()
      .exec();
    return {
      items: rows.slice(0, limit).map(event),
      ...(rows.length > limit ? { nextCursor: rows[limit - 1]._id.toString() } : {}),
    };
  }
  async function listActionPolicies(
    params: Parameters<ActionGovernanceMethods['listActionPolicies']>[0],
  ) {
    scope(params.tenantId);
    return latest(params.tenantId);
  }
  async function getActionPoliciesForScopes(
    params: Parameters<ActionGovernanceMethods['getActionPoliciesForScopes']>[0],
  ) {
    scope(params.tenantId);
    if (
      !Array.isArray(params.scopes) ||
      params.scopes.some(
        (s) => !['group', 'role', 'project'].includes(s.scopeType) || !text(s.scopeId),
      )
    )
      throw new ActionGovernanceError('ACTION_POLICY_INVALID');
    if (params.scopes.length === 0) return [];
    return latest(params.tenantId, params.scopes);
  }
  async function saveActionPolicy(
    params: Parameters<ActionGovernanceMethods['saveActionPolicy']>[0],
  ): Promise<ActionPolicy> {
    ownerScope(params.tenantId, params.updatedBy);
    const parsed = actionPolicyInputSchema.safeParse(params.input);
    if (
      !parsed.success ||
      !Number.isSafeInteger(params.expectedVersion) ||
      params.expectedVersion < 0 ||
      params.expectedVersion >= 2147483647
    )
      throw new ActionGovernanceError('ACTION_POLICY_INVALID');
    await ensureIndexes();
    const input = parsed.data;
    const match = { tenantId: params.tenantId, scopeType: input.scopeType, scopeId: input.scopeId };
    const previous = await policies.findOne(match).sort({ version: -1 }).lean().exec();
    if ((previous?.version ?? 0) !== params.expectedVersion)
      throw new ActionPolicyVersionConflictError();
    const old = previous ? policy(previous) : null;
    const { version: _version, updatedBy: _by, updatedAt: _at, ...previousInput } = old ?? {};
    const current: ActionPolicy = {
      ...input,
      version: params.expectedVersion + 1,
      updatedBy: params.updatedBy,
      updatedAt: new Date().toISOString(),
    };
    try {
      return policy(
        await policies.create({
          ...match,
          version: current.version,
          payload: JSON.stringify(current),
          previous: old ? JSON.stringify(previousInput) : null,
          updatedBy: current.updatedBy,
          updatedAt: new Date(current.updatedAt),
        }),
      );
    } catch (error) {
      if (duplicate(error)) throw new ActionPolicyVersionConflictError();
      throw error;
    }
  }
  async function listActionPolicyVersions(
    params: Parameters<ActionGovernanceMethods['listActionPolicyVersions']>[0],
  ): Promise<ActionPolicyHistoryItem[]> {
    scope(params.tenantId);
    if (!text(params.scopeId) || !['group', 'role', 'project'].includes(params.scopeType))
      throw new ActionGovernanceError('ACTION_POLICY_INVALID');
    const rows = await policies
      .find({ tenantId: params.tenantId, scopeType: params.scopeType, scopeId: params.scopeId })
      .sort({ version: 1 })
      .lean()
      .exec();
    return rows.map((row) => ({
      current: policy(row),
      previous:
        row.previous === null
          ? null
          : actionPolicyInputSchema.strip().parse(storedJson(row.previous)),
    }));
  }
  return {
    appendActionLogEvent,
    listActionLogEvents,
    listActionPolicies,
    getActionPoliciesForScopes,
    saveActionPolicy,
    listActionPolicyVersions,
  };
}
