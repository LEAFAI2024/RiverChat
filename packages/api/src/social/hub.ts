import { Router } from 'express';
import type { SocialMethods } from '@librechat/data-schemas';
import type { Router as ExpressRouter } from 'express';
import type {
  DirectAgentCapabilityRequest,
  DirectAgentCapabilityResult,
} from './directAgentCapabilityAuthorization';
import type {
  AgentReceiptAuthorityEvidence,
  AgentReceiptCapability,
} from './agentReceiptAuthorization';
import type { CheckAgentReceiveSource } from './agentReceiveAuthorization';
import type { CheckHubV2Authorization } from './authorizationV2';
import type { CheckHubAuthorization } from './authorization';
import type { PlatformAgentMapping } from './agentProvision';
import {
  createHubAddressResolverHandler,
  getHubResolverConfig,
  verifyHubResolverToken,
} from './resolver';
import { createDirectAgentCapabilityAuthorizationHandler } from './directAgentCapabilityAuthorization';
import { createAgentReceiveAuthorizationHandler } from './agentReceiveAuthorization';
import { createAgentReceiptAuthorizationHandler } from './agentReceiptAuthorization';
import { createPlatformSocialAgentProvisionHandler } from './agentProvisionHandler';
import { createHubAuthorizationHandler } from './authorization';

export type SocialHubRouterOptions = {
  db: Pick<SocialMethods, 'getActiveSocialHubAddress'>;
  env: NodeJS.ProcessEnv;
  oidcRouter?: ExpressRouter;
  checkHubAuthorization?: CheckHubAuthorization;
  checkHubV2Authorization?: CheckHubV2Authorization;
  checkAgentReceiveSource?: CheckAgentReceiveSource;
  checkAgentReceiptAuthority?: (
    capability: AgentReceiptCapability,
  ) => Promise<AgentReceiptAuthorityEvidence | null>;
  checkDirectAgentCapability?: (
    request: DirectAgentCapabilityRequest,
  ) => Promise<DirectAgentCapabilityResult | null>;
  provisionPlatformAgent?: (selector: {
    tenantId: string;
    agentId: string;
  }) => Promise<PlatformAgentMapping>;
  logError: (message: string) => void;
};

export function createSocialHubRouter(options: SocialHubRouterOptions): ExpressRouter {
  const router = Router();
  const v1Router = Router();

  if (options.oidcRouter) {
    v1Router.use('/oidc', options.oidcRouter);
  }
  v1Router.post(
    '/platform-agents\\:provision',
    createPlatformSocialAgentProvisionHandler({
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      provision: options.provisionPlatformAgent,
      logFailure: options.logError,
    }),
  );
  v1Router.post(
    '/hub-receipt\\:authorize',
    createAgentReceiptAuthorizationHandler({
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      checkCurrent: options.checkAgentReceiptAuthority,
    }),
  );
  v1Router.post(
    '/hub-capability\\:authorize',
    createDirectAgentCapabilityAuthorizationHandler({
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      checkCurrent: options.checkDirectAgentCapability,
    }),
  );
  v1Router.post(
    '/hub-agent-receive\\:authorize',
    createAgentReceiveAuthorizationHandler({
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      checkSource: options.checkAgentReceiveSource,
    }),
  );
  v1Router.post(
    '/hub-authorization\\:check',
    createHubAuthorizationHandler({
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      check: options.checkHubAuthorization,
      checkV2: options.checkHubV2Authorization,
    }),
  );
  v1Router.post(
    '/hub-addresses\\:resolve',
    createHubAddressResolverHandler({
      db: options.db,
      getConfig: () => getHubResolverConfig(options.env),
      verifyToken: verifyHubResolverToken,
      logError: options.logError,
    }),
  );

  router.use('/v1', v1Router);
  return router;
}
