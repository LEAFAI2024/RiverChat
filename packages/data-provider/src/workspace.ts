import { z } from 'zod';
import type { TAgentQueuedTurnReceipt } from './types/queuedTurns';
import type { LeafRoomRequest } from './leaf';

export const workspaceConfigSchema = z.object({
  enabled: z.boolean().default(false),
  masterAgentId: z.string().trim().min(1).max(256).optional(),
  pageSize: z.number().int().min(1).max(100).default(30),
  maxDescriptionLength: z.number().int().min(1).max(4000).default(2000),
  maxDispatchLength: z.number().int().min(1).max(12000).default(8000),
  todoWake: z
    .object({
      enabled: z.boolean().default(false),
      pollIntervalMs: z.number().int().min(1000).max(60000).default(5000),
      batchSize: z.number().int().min(1).max(100).default(25),
    })
    .default(() => ({ enabled: false, pollIntervalMs: 5000, batchSize: 25 })),
});

export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;
export interface WorkspaceSettings {
  enabled: boolean;
  todoWakeEnabled: boolean;
  masterAgentConfigured: boolean;
  maxDescriptionLength: number;
  maxDispatchLength: number;
}
export interface WorkspaceConversation {
  conversationId: string;
  title: string;
  description: string;
  descriptionRevision: number;
  agentId?: string;
  projectId?: string;
  isMaster: boolean;
}
export interface WorkspacePage {
  items: WorkspaceConversation[];
  nextCursor?: string;
}
export interface WorkspaceMasterInput {
  agentId?: string;
  leafRoom?: LeafRoomRequest;
}
export interface WorkspaceDescriptionInput {
  description: string;
  revision: number;
}
export interface WorkspaceDispatchInput {
  sourceConversationId: string;
  targetConversationId: string;
  descriptionRevision: number;
  instruction: string;
  clientRequestId: string;
}
export interface WorkspaceDispatchResult {
  conversationId: string;
  receipt: TAgentQueuedTurnReceipt;
}

export const workspaceDescriptionSchema = z
  .object({
    description: z.string().max(4000),
    revision: z.number().int().nonnegative(),
  })
  .strict();

export const workspaceDispatchSchema = z
  .object({
    sourceConversationId: z.string().uuid(),
    targetConversationId: z.string().uuid(),
    descriptionRevision: z.number().int().nonnegative(),
    instruction: z
      .string()
      .trim()
      .min(1)
      .max(12000)
      .refine((text) => !text.includes('\0')),
    clientRequestId: z.string().trim().min(1).max(128),
  })
  .strict();
