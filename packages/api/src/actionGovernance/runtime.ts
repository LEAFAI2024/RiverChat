import { actionGovernanceConfigSchema } from 'librechat-data-provider';
import type { ActionGovernanceConfig, ActionGovernanceMethods } from 'librechat-data-provider';
import type { OwnedNativeInstructionImageReader } from 'librechat-data-provider';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type { Request, Router } from 'express';
import type { Readable } from 'node:stream';
import type { WhatsAppExecutionDependencies } from './execution';
import type { WhatsAppActionGenerationPort } from './generation';
import type { ActionGovernanceAdminOptions } from './admin';
import type { AuthContext } from '../leaf/foundation/types';
import type { ServerRequest } from '../types/http';
import { createActionGovernanceAdminRouter } from './admin';
import { createActionLogRouter } from './http';

export interface ActionGovernanceDependencies {
  store: ActionGovernanceMethods;
  sources?: OwnedNativeUserInstructionReader;
  images?: OwnedNativeInstructionImageReader;
  openImage?: (
    request: ServerRequest,
    storage: {
      source: string;
      filepath: string;
      storageKey?: string;
      storageRegion?: string;
    },
  ) => Promise<Readable>;
  detectImage?: (bytes: Buffer) => Promise<{ mime: string } | undefined>;
  generation?: WhatsAppActionGenerationPort;
  assessWhatsAppAction?: WhatsAppExecutionDependencies['score'];
  loadConfig: (options: {
    baseOnly: true;
  }) => Promise<{ config?: { actionGovernance?: ActionGovernanceConfig } }>;
}
export interface ActionGovernanceRuntimeOptions {
  dependencies: ActionGovernanceDependencies;
  actor: (request: Request) => Promise<AuthContext>;
  authorizeRead: (request: Request) => Promise<void>;
  allowedProjects: (actor: AuthContext) => Promise<string[]>;
  requireAuth: ActionGovernanceAdminOptions['requireAuth'];
  admin: ActionGovernanceAdminOptions['context'];
  projects: ActionGovernanceAdminOptions['projects'];
}

export interface ActionGovernanceRuntime {
  router: Router;
  adminRouter: Router;
  settings: () => Promise<ActionGovernanceConfig>;
}

/** Composition only: verified actors and database methods come from the application caller. */
export function createActionGovernanceRuntime(
  options: ActionGovernanceRuntimeOptions,
): ActionGovernanceRuntime {
  const settings = async (): Promise<ActionGovernanceConfig> => {
    const config = await options.dependencies.loadConfig({ baseOnly: true });
    return actionGovernanceConfigSchema.parse(config.config?.actionGovernance ?? {});
  };
  const router = createActionLogRouter({
    requireAuth: options.requireAuth,
    context: async (request) => {
      await options.authorizeRead(request);
      const actor = await options.actor(request);
      return {
        tenantId: actor.tenantId,
        userId: actor.riverUserId,
        authorizedProjectIds: await options.allowedProjects(actor),
      };
    },
    read: async (scope) => {
      const config = await settings();
      return options.dependencies.store.listActionLogEvents({
        ...scope,
        limit: config.logPageSize,
      });
    },
  });
  const adminRouter = createActionGovernanceAdminRouter({
    requireAuth: options.requireAuth,
    context: options.admin,
    store: options.dependencies.store,
    projects: options.projects,
    defaults: async () => (await settings()).policyDefaults,
  });
  return { router, adminRouter, settings };
}
