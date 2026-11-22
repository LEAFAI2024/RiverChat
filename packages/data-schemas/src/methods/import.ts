import type { FilterQuery, Model } from 'mongoose';
import type { IConversation, IMessage } from '~/types';
import type { NotebookMethods } from './notebook';
import { normalizeWorkspaceUserId, workspaceMasterConversationId } from './workspace';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { refreshChatProjectStatsForUser } from './chatProject';

export interface ConversationImportCleanupScope {
  user: string;
  conversationIds: readonly string[];
  tenantId?: string;
}

export interface ConversationImportMethods {
  deleteImportedMessages(scope: ConversationImportCleanupScope): Promise<void>;
  deleteImportedConversations(scope: ConversationImportCleanupScope): Promise<void>;
}

type ConversationImportMethodsDependencies = Partial<
  Pick<NotebookMethods, 'revokeDailyLogsForConversations'>
>;

/** Keeps generated UUID arrays well below MongoDB's 16 MiB command limit. */
export const CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE = 10_000;

function createImportCleanupFilter<T>(
  scope: ConversationImportCleanupScope,
  conversationIds: readonly string[],
): FilterQuery<T> {
  return {
    user: normalizeWorkspaceUserId(scope.user),
    conversationId: { $in: conversationIds },
    ...(scope.tenantId == null ? { tenantId: { $exists: false } } : { tenantId: scope.tenantId }),
  };
}

function chunkConversationIds(conversationIds: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (
    let index = 0;
    index < conversationIds.length;
    index += CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE
  ) {
    chunks.push(conversationIds.slice(index, index + CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE));
  }
  return chunks;
}

export function createConversationImportMethods(
  mongoose: typeof import('mongoose'),
  deps: ConversationImportMethodsDependencies = {},
): ConversationImportMethods {
  async function revokeDailyLogSources(scope: ConversationImportCleanupScope): Promise<void> {
    if (!mongoose.isObjectIdOrHexString(scope.user)) {
      return;
    }
    const revokeDailyLogs = deps.revokeDailyLogsForConversations;
    if (!revokeDailyLogs) {
      throw new Error('DAILY_LOG_REVOCATION_UNAVAILABLE');
    }

    const Conversation = mongoose.models.Conversation as Model<IConversation>;
    const masterId = workspaceMasterConversationId({
      userId: scope.user,
      tenantId: scope.tenantId,
    });
    const masterIds = await runAsSystem(async () => {
      const ids = new Set<string>();
      for (const conversationIds of chunkConversationIds(scope.conversationIds)) {
        const currentMasterIds: string[] = await Conversation.distinct('conversationId', {
          ...createImportCleanupFilter<IConversation>(scope, conversationIds),
          workspaceRole: 'master',
        });
        for (const conversationId of currentMasterIds) {
          ids.add(conversationId);
        }
      }
      return ids;
    });
    const conversations = [...new Set(scope.conversationIds)]
      .filter((conversationId) => conversationId !== masterId && !masterIds.has(conversationId))
      .map((conversationId) => ({
        conversationId,
        ...(scope.tenantId == null ? {} : { tenantId: scope.tenantId }),
      }));
    if (conversations.length === 0) {
      return;
    }

    const result = await revokeDailyLogs(scope.user, conversations);
    if (!result.ok) {
      throw new Error(result.code);
    }
  }

  async function deleteImportedMessages(scope: ConversationImportCleanupScope): Promise<void> {
    if (scope.conversationIds.length === 0) {
      return;
    }
    await revokeDailyLogSources(scope);
    const Message = mongoose.models.Message as Model<IMessage>;
    const Conversation = mongoose.models.Conversation as Model<IConversation>;
    const masterId = workspaceMasterConversationId({
      userId: scope.user,
      tenantId: scope.tenantId,
    });
    await runAsSystem(async () => {
      for (const conversationIds of chunkConversationIds(scope.conversationIds)) {
        const masterIds: string[] = await Conversation.distinct('conversationId', {
          ...createImportCleanupFilter<IConversation>(scope, conversationIds),
          workspaceRole: 'master',
        });
        await Message.deleteMany({
          ...createImportCleanupFilter<IMessage>(scope, conversationIds),
          conversationId: { $in: conversationIds, $nin: [masterId, ...masterIds] },
        });
      }
    });
  }

  async function deleteImportedConversations(scope: ConversationImportCleanupScope): Promise<void> {
    if (scope.conversationIds.length === 0) {
      return;
    }
    await revokeDailyLogSources(scope);
    const Conversation = mongoose.models.Conversation as Model<IConversation>;
    const masterId = workspaceMasterConversationId({
      userId: scope.user,
      tenantId: scope.tenantId,
    });
    const projectIds = await runAsSystem(async () => {
      const affectedProjectIds = new Set<string>();
      for (const conversationIds of chunkConversationIds(scope.conversationIds)) {
        const filter: FilterQuery<IConversation> = {
          ...createImportCleanupFilter<IConversation>(scope, conversationIds),
          conversationId: { $in: conversationIds, $ne: masterId },
          workspaceRole: { $ne: 'master' },
        };
        const affectedProjects = await Conversation.distinct('chatProjectId', filter);
        for (const projectId of affectedProjects) {
          if (projectId) {
            affectedProjectIds.add(String(projectId));
          }
        }
        await Conversation.deleteMany(filter);
      }
      return [...affectedProjectIds];
    });
    const context = tenantStorage.getStore();
    await tenantStorage.run(
      { ...context, tenantId: scope.tenantId, userId: scope.user },
      async () => {
        await Promise.all(
          projectIds.map((projectId) =>
            refreshChatProjectStatsForUser(mongoose, scope.user, projectId),
          ),
        );
      },
    );
  }

  return { deleteImportedMessages, deleteImportedConversations };
}
