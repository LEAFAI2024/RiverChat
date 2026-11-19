import { configSchema } from 'librechat-data-provider';
import type { BrowserTransportSchedulerOptions } from './browserTransportScheduler';
import type { CapabilityHubJwksResponse } from './capabilityHubLocalProvider';
import type { CapabilityHubBrowserManifest } from './capabilityHubRuntime';
import type { ParsedServerConfig } from '~/mcp/types';
import {
  createCapabilityHubLocalTestProvider,
  createCapabilityHubLocalPocProvider,
  createCapabilityHubBrowserBindings,
  createCapabilityHubJwksHandler,
} from './capabilityHubLocalProvider';
import {
  createCapabilityHubMCPComposition,
  isCapabilityHubBrowserConfig,
} from './capabilityHubRuntime';
import { createCapabilitySourceIdentity } from './capabilityHub';

type Source = {
  tenantId: string;
  serverName: string;
  sourceRef: string;
  sourceRevision: string;
  enabled: boolean;
  manifest?: CapabilityHubBrowserManifest;
};

type Settings = {
  enabled: boolean;
  maxOutcomeRecords: number;
  cleanupTimeoutMs: number;
  sources: Source[];
};
type LocalPocSettings = Settings & {
  profile?: 'single-process-local';
};
type ResolveServer = (serverName: string) => Promise<ParsedServerConfig | undefined>;
type Bootstrap = { initialize: (getServerConfig: ResolveServer) => Promise<void> };

/** Custom YAML is kept sparse, so resolve Browser scheduling defaults here too. */
export function resolveBrowserTransportSchedulerOptions(
  configured: Partial<BrowserTransportSchedulerOptions> | undefined,
): BrowserTransportSchedulerOptions {
  return configSchema.shape.capabilityHub.parse({ browserTransport: configured }).browserTransport;
}

/** Composes the local provider only from explicitly configured, resolved MCP sources. */
export function createCapabilityHubLocalBootstrap({
  app,
  appConfig,
  mode,
  browserRunLeaseMs,
  reauthorizeBrowserOwner,
}: {
  app: {
    locals: Record<string, unknown>;
    get: (
      path: string,
      handler: (request: { method?: string }, response: CapabilityHubJwksResponse) => void,
    ) => unknown;
  };
  appConfig:
    | {
        config?: {
          capabilityHub?: {
            localTest?: Settings;
            localPoc?: LocalPocSettings;
            browserTransport?: Partial<BrowserTransportSchedulerOptions>;
          };
        };
      }
    | undefined;
  mode?: string;
  /** Trusted process configuration for local acceptance; omitted keeps the one-hour default. */
  browserRunLeaseMs?: number;
  reauthorizeBrowserOwner?: (
    userId: string,
    tenantId: string,
    conversationId?: string,
  ) => Promise<boolean>;
}): Bootstrap {
  const hubSettings = appConfig?.config?.capabilityHub;
  const localTest = hubSettings?.localTest;
  const localPoc = hubSettings?.localPoc;
  if (localTest?.enabled && localPoc?.enabled) {
    throw new Error('Capability Hub localTest and localPoc cannot both be enabled');
  }
  const settings = localPoc?.enabled ? localPoc : localTest;
  if (!settings?.enabled) {
    return { initialize: async (_getServerConfig: ResolveServer) => {} };
  }
  if (
    localPoc?.enabled &&
    (localPoc.profile !== 'single-process-local' ||
      !settings.sources.some((source) => source.enabled))
  ) {
    throw new Error(
      'Capability Hub localPoc requires its explicit profile and a registered source',
    );
  }
  if (
    localPoc?.enabled &&
    settings.sources.some(
      (source) =>
        source.enabled &&
        (!source.manifest ||
          source.manifest.tools.length === 0 ||
          source.manifest.sourceRevision !== source.sourceRevision),
    )
  ) {
    throw new Error('Capability Hub localPoc requires a revision-pinned Browser manifest');
  }
  const runtimeMode = mode === 'development' || mode === 'test' ? mode : 'production';
  const provider = localPoc?.enabled
    ? createCapabilityHubLocalPocProvider(
        {
          enabled: true,
          profile: 'single-process-local',
          maxOutcomeRecords: localPoc.maxOutcomeRecords,
        },
        { browserRunLeaseMs },
      )
    : createCapabilityHubLocalTestProvider(
        {
          enabled: true,
          maxOutcomeRecords: settings.maxOutcomeRecords,
          runtimeMode,
        },
        { browserRunLeaseMs },
      );
  app.get(provider.jwksPath, createCapabilityHubJwksHandler(provider));
  return {
    async initialize(getServerConfig: ResolveServer): Promise<void> {
      for (const source of settings.sources) {
        if (!source.enabled) {
          continue;
        }
        if (source.manifest && source.manifest.sourceRevision !== source.sourceRevision) {
          throw new Error('Capability Hub Browser manifest revision mismatch');
        }
        const config = await getServerConfig(source.serverName);
        if (!config || !isCapabilityHubBrowserConfig(config)) {
          throw new Error('Capability Hub local source configuration unavailable');
        }
        const identity = createCapabilitySourceIdentity({
          serverName: source.serverName,
          config,
          sourceRevision: source.sourceRevision,
        });
        const bindings = createCapabilityHubBrowserBindings({
          sourceRef: source.sourceRef,
          sourceRevision: source.sourceRevision,
          sourceIdentity: identity,
        });
        provider.registerSource({ ...source, sourceIdentity: identity, bindings });
      }
      app.locals.capabilityHubMCPComposition = createCapabilityHubMCPComposition({
        port: provider.port,
        reauthorizeBrowserOwner,
        resolveSourceRevision: provider.resolveSourceRevision,
        createCleanupSignal: () => AbortSignal.timeout(settings.cleanupTimeoutMs),
        browserSchedulerOptions: resolveBrowserTransportSchedulerOptions(
          appConfig?.config?.capabilityHub?.browserTransport,
        ),
        resolveBrowserManifest: ({ tenantId, serverName }) => {
          const candidates = settings.sources.filter((source) => source.serverName === serverName);
          if (!candidates.length) return undefined;
          const source = candidates.find(
            (candidate) => candidate.tenantId === tenantId && candidate.enabled,
          );
          return { managed: true, ...(source?.manifest && { manifest: source.manifest }) };
        },
        listBrowserServers: (tenantId) =>
          settings.sources
            .filter(
              (source) => source.tenantId === tenantId && source.enabled && source.manifest != null,
            )
            .map((source) => source.serverName),
      });
    },
  };
}
