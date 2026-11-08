import type { Model, PipelineStage } from 'mongoose';
import type { ITransaction } from '~/schema/transaction';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

const CREDITS_PER_USD = 1_000_000;
const INCOMPLETE_COMPLETION_MULTIPLIER = 1.15;
const MAX_USAGE_BREAKDOWN_ROWS = 100;

export interface UsageMetricsQuery {
  scope: UsageMetricsScope;
  from: Date;
  to: Date;
  userId?: string;
  model?: string;
  groupId?: string;
}

export type UsageMetricsScope =
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'legacy_unscoped' }
  | { kind: 'system' };

export interface UsageMetricsAmount {
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
}

export interface UsageMetricsUser extends UsageMetricsAmount {
  userId: string;
  name: string;
  username: string | null;
}

export interface UsageMetricsModel extends UsageMetricsAmount {
  model: string;
}

export interface UsageMetricsDay extends UsageMetricsAmount {
  date: string;
  conversationsWithRecordedCost: number;
}

export interface UsageMetricsGroup extends UsageMetricsAmount {
  groupId: string;
  usersWithRecordedTokenUsage: number;
  conversationsWithRecordedTokenUsage: number;
}

export interface UsageMetricsContext extends UsageMetricsAmount {
  context: string;
}

export interface UsageMetricsSnapshot extends UsageMetricsAmount {
  tenantId: string | null;
  scope: UsageMetricsScope['kind'];
  currency: 'USD';
  period: { from: string; to: string; timeZone: 'UTC' };
  source: 'recorded_transactions';
  estimated: true;
  /** Distinct identities with recorded prompt/completion usage; not all chat activity. */
  activity: {
    usersWithRecordedTokenUsage: number;
    conversationsWithRecordedTokenUsage: number;
  };
  breakdowns: {
    users: UsageMetricsUser[];
    usersTruncated: boolean;
    models: UsageMetricsModel[];
    modelsTruncated: boolean;
    days: UsageMetricsDay[];
    groups: UsageMetricsGroup[];
    groupsTruncated: boolean;
    contexts: UsageMetricsContext[];
    multiGroupScope: UsageMetricsAmount;
    unattributed: UsageMetricsAmount;
  };
}

interface AggregateAmount {
  estimatedCostUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  transactionRows?: number;
  unpricedRows?: number;
}

interface AggregateUser extends AggregateAmount {
  userId: string;
  name: string;
  username: string | null;
}

interface AggregateModel extends AggregateAmount {
  model: string;
}

interface AggregateDay extends AggregateAmount {
  date: string;
  conversationsWithRecordedCost: number;
}

interface AggregateGroup extends AggregateAmount {
  groupId: string;
}

interface AggregateGroupActivity {
  _id: string;
  count: number;
}

interface AggregateContext extends AggregateAmount {
  context: string;
}

interface UsageMetricsFacets {
  totals: AggregateAmount[];
  usersWithRecordedTokenUsage: Array<{ count: number }>;
  conversationsWithRecordedTokenUsage: Array<{ count: number }>;
  users: AggregateUser[];
  models: AggregateModel[];
  days: AggregateDay[];
  groups: AggregateGroup[];
  groupUsers: AggregateGroupActivity[];
  groupConversations: AggregateGroupActivity[];
  contexts: AggregateContext[];
  multiGroupScope: AggregateAmount[];
  unattributed: AggregateAmount[];
}

export interface UsageMetricsMethods {
  getUsageMetrics: (query: UsageMetricsQuery) => Promise<UsageMetricsSnapshot>;
}

function amount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeAmount(value: AggregateAmount): UsageMetricsAmount {
  return {
    estimatedCostUsd: amount(value.estimatedCostUsd),
    inputTokens: amount(value.inputTokens),
    outputTokens: amount(value.outputTokens),
    transactionRows: amount(value.transactionRows),
    unpricedRows: amount(value.unpricedRows),
  };
}

/**
 * Reads the tenant's recorded token transactions and summarizes their configured-price estimate.
 * Transaction rows contain the same USD×1e6 credits used by billing; incomplete-completion rows
 * have LibreChat's internal 15% cancellation surcharge removed for this API-cost estimate.
 */
export function createUsageMetricsMethods(
  mongoose: typeof import('mongoose'),
): UsageMetricsMethods {
  async function getUsageMetrics(query: UsageMetricsQuery): Promise<UsageMetricsSnapshot> {
    const contextTenantId = getTenantId();
    let tenantMatch: Record<string, unknown>;
    let userTenantMatch: Record<string, unknown>;
    if (query.scope.kind === 'tenant') {
      if (
        !query.scope.tenantId ||
        query.scope.tenantId === SYSTEM_TENANT_ID ||
        contextTenantId !== query.scope.tenantId
      ) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: query.scope.tenantId };
      userTenantMatch = { tenantId: query.scope.tenantId };
    } else if (query.scope.kind === 'legacy_unscoped') {
      if (contextTenantId !== undefined) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: { $exists: false } };
      userTenantMatch = { tenantId: { $exists: false } };
    } else if (query.scope.kind === 'system') {
      if (contextTenantId !== SYSTEM_TENANT_ID) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = {};
      userTenantMatch = {};
    } else {
      throw new Error('USAGE_METRICS_TENANT_SCOPE_REQUIRED');
    }
    if (
      !(query.from instanceof Date) ||
      Number.isNaN(query.from.getTime()) ||
      !(query.to instanceof Date) ||
      Number.isNaN(query.to.getTime()) ||
      query.from >= query.to
    ) {
      throw new Error('USAGE_METRICS_DATE_RANGE_INVALID');
    }

    const Transaction = mongoose.models.Transaction as Model<ITransaction> | undefined;
    if (!Transaction) {
      throw new Error('USAGE_METRICS_TRANSACTION_MODEL_UNAVAILABLE');
    }

    const match: Record<string, unknown> = {
      ...tenantMatch,
      createdAt: { $gte: query.from, $lt: query.to },
      tokenType: { $in: ['prompt', 'completion'] },
    };
    if (query.userId) {
      if (!mongoose.isObjectIdOrHexString(query.userId)) {
        throw new Error('USAGE_METRICS_USER_ID_INVALID');
      }
      match.user = new mongoose.Types.ObjectId(query.userId);
    }
    if (query.model) {
      match.model = query.model;
    }
    if (query.groupId) {
      if (!/^[1-9][0-9]*$/.test(query.groupId)) {
        throw new Error('USAGE_METRICS_GROUP_ID_INVALID');
      }
    }

    const groupFilter: PipelineStage.Facet['$facet'][string] = query.groupId
      ? [{ $match: { groupId: query.groupId } }]
      : [];

    const userModel = mongoose.models.User;
    const userStages: PipelineStage.Facet['$facet'][string] = [
      ...groupFilter,
      {
        $group: {
          _id: '$user',
          estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
          inputTokens: {
            $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
          },
          outputTokens: {
            $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
          },
          transactionRows: { $sum: 1 },
          unpricedRows: { $sum: '$__unpriced' },
        },
      },
      { $sort: { estimatedCostUsd: -1, _id: 1 } },
      { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
    ];

    if (userModel) {
      userStages.push(
        {
          $lookup: {
            // MongoDB requires the collection name for $lookup; this only reads model metadata.
            // eslint-disable-next-line no-restricted-syntax
            from: userModel.collection.name,
            let: { usageUserId: '$_id' },
            pipeline: [
              {
                $match: {
                  ...userTenantMatch,
                  $expr: {
                    $and: [
                      { $eq: ['$_id', '$$usageUserId'] },
                      ...(query.scope.kind === 'tenant'
                        ? [{ $eq: ['$tenantId', query.scope.tenantId] }]
                        : []),
                    ],
                  },
                },
              },
              { $project: { _id: 0, name: 1, username: 1 } },
            ],
            as: '__user',
          },
        },
        {
          $project: {
            _id: 0,
            userId: { $toString: '$_id' },
            name: {
              $ifNull: [{ $arrayElemAt: ['$__user.name', 0] }, { $toString: '$_id' }],
            },
            username: { $ifNull: [{ $arrayElemAt: ['$__user.username', 0] }, null] },
            estimatedCostUsd: 1,
            inputTokens: 1,
            outputTokens: 1,
            transactionRows: 1,
            unpricedRows: 1,
          },
        },
      );
    } else {
      userStages.push({
        $project: {
          _id: 0,
          userId: { $toString: '$_id' },
          name: { $toString: '$_id' },
          username: { $literal: null },
          estimatedCostUsd: 1,
          inputTokens: 1,
          outputTokens: 1,
          transactionRows: 1,
          unpricedRows: 1,
        },
      });
    }

    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $set: {
          __tokens: { $abs: { $ifNull: ['$rawAmount', 0] } },
          __unpriced: { $cond: [{ $isNumber: '$tokenValue' }, 0, 1] },
          __estimatedCostUsd: {
            $cond: [
              { $isNumber: '$tokenValue' },
              {
                $divide: [
                  { $abs: '$tokenValue' },
                  {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$tokenType', 'completion'] },
                          { $eq: ['$context', 'incomplete'] },
                        ],
                      },
                      CREDITS_PER_USD * INCOMPLETE_COMPLETION_MULTIPLIER,
                      CREDITS_PER_USD,
                    ],
                  },
                ],
              },
              0,
            ],
          },
          __day: {
            $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' },
          },
        },
      },
      {
        $facet: {
          usersWithRecordedTokenUsage: [
            ...groupFilter,
            { $match: { user: { $type: 'objectId' } } },
            { $group: { _id: '$user' } },
            { $count: 'count' },
          ],
          conversationsWithRecordedTokenUsage: [
            ...groupFilter,
            { $match: { conversationId: { $type: 'string', $ne: '' } } },
            { $group: { _id: '$conversationId' } },
            { $count: 'count' },
          ],
          totals: [
            ...groupFilter,
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
          users: userStages,
          models: [
            ...groupFilter,
            {
              $group: {
                _id: { $ifNull: ['$model', 'unknown'] },
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                model: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          days: [
            ...groupFilter,
            {
              $group: {
                _id: {
                  date: '$__day',
                  conversationId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$conversationId' }, 'string'] },
                          { $ne: ['$conversationId', ''] },
                          { $isNumber: '$tokenValue' },
                        ],
                      },
                      '$conversationId',
                      null,
                    ],
                  },
                },
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $group: {
                _id: '$_id.date',
                estimatedCostUsd: { $sum: '$estimatedCostUsd' },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                transactionRows: { $sum: '$transactionRows' },
                unpricedRows: { $sum: '$unpricedRows' },
                conversationsWithRecordedCost: {
                  $sum: { $cond: [{ $ne: ['$_id.conversationId', null] }, 1, 0] },
                },
              },
            },
            { $sort: { _id: 1 } },
            {
              $project: {
                _id: 0,
                date: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
                conversationsWithRecordedCost: 1,
              },
            },
          ],
          groups: [
            { $match: { groupId: { $type: 'string' } } },
            {
              $group: {
                _id: '$groupId',
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                groupId: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          groupUsers: [
            { $match: { groupId: { $type: 'string' }, user: { $type: 'objectId' } } },
            { $group: { _id: { groupId: '$groupId', user: '$user' } } },
            { $group: { _id: '$_id.groupId', count: { $sum: 1 } } },
          ],
          groupConversations: [
            {
              $match: {
                groupId: { $type: 'string' },
                conversationId: { $type: 'string', $ne: '' },
              },
            },
            { $group: { _id: { groupId: '$groupId', conversationId: '$conversationId' } } },
            { $group: { _id: '$_id.groupId', count: { $sum: 1 } } },
          ],
          contexts: [
            ...groupFilter,
            {
              $group: {
                _id: { $ifNull: ['$context', 'unclassified'] },
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            {
              $project: {
                _id: 0,
                context: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          multiGroupScope: [
            { $match: { groupScopeType: 'multi' } },
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
          unattributed: [
            { $match: { groupId: { $exists: false }, groupScopeType: { $exists: false } } },
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                inputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0] },
                },
                outputTokens: {
                  $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0] },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
        },
      },
    ];

    const [facets] = await Transaction.aggregate<UsageMetricsFacets>(pipeline).exec();
    const totals = normalizeAmount(facets?.totals[0] ?? {});
    const users = facets?.users ?? [];
    const models = facets?.models ?? [];
    const groupUserCounts = new Map(
      (facets?.groupUsers ?? []).map(({ _id, count }) => [_id, count]),
    );
    const groupConversationCounts = new Map(
      (facets?.groupConversations ?? []).map(({ _id, count }) => [_id, count]),
    );

    return {
      tenantId: query.scope.kind === 'tenant' ? query.scope.tenantId : null,
      scope: query.scope.kind,
      currency: 'USD',
      period: {
        from: query.from.toISOString(),
        to: query.to.toISOString(),
        timeZone: 'UTC',
      },
      source: 'recorded_transactions',
      estimated: true,
      activity: {
        usersWithRecordedTokenUsage: amount(facets?.usersWithRecordedTokenUsage[0]?.count),
        conversationsWithRecordedTokenUsage: amount(
          facets?.conversationsWithRecordedTokenUsage[0]?.count,
        ),
      },
      ...totals,
      breakdowns: {
        users: users.slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((user) => ({
          ...normalizeAmount(user),
          userId: user.userId,
          name: user.name,
          username: user.username,
        })),
        usersTruncated: users.length > MAX_USAGE_BREAKDOWN_ROWS,
        models: models.slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((model) => ({
          ...normalizeAmount(model),
          model: model.model,
        })),
        modelsTruncated: models.length > MAX_USAGE_BREAKDOWN_ROWS,
        days: (facets?.days ?? []).map((day) => ({
          ...normalizeAmount(day),
          date: day.date,
          conversationsWithRecordedCost: day.conversationsWithRecordedCost,
        })),
        groups: (facets?.groups ?? []).slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((group) => ({
          ...normalizeAmount(group),
          groupId: group.groupId,
          usersWithRecordedTokenUsage: groupUserCounts.get(group.groupId) ?? 0,
          conversationsWithRecordedTokenUsage: groupConversationCounts.get(group.groupId) ?? 0,
        })),
        groupsTruncated: (facets?.groups ?? []).length > MAX_USAGE_BREAKDOWN_ROWS,
        contexts: (facets?.contexts ?? []).map((context) => ({
          ...normalizeAmount(context),
          context: context.context,
        })),
        multiGroupScope: normalizeAmount(facets?.multiGroupScope[0] ?? {}),
        unattributed: normalizeAmount(facets?.unattributed[0] ?? {}),
      },
    };
  }

  return { getUsageMetrics };
}
