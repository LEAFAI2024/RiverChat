import { configSchema } from 'librechat-data-provider';
import type {
  CapabilityHubJwksResponse,
  CapabilityHubLocalSourceRegistration,
} from './capabilityHubLocalProvider';
import type { BrowserTransportSchedulerOptions } from './browserTransportScheduler';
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
import { createBrowserRunRecovery } from './browserRunRecovery';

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
        mcpSettings?: { allowedDomains?: string[] | null; allowedAddresses?: string[] | null };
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
    ? createCapabilityHubLocalPocProvider({
        enabled: true,
        profile: 'single-process-local',
        maxOutcomeRecords: localPoc.maxOutcomeRecords,
      })
    : createCapabilityHubLocalTestProvider({
        enabled: true,
        maxOutcomeRecords: settings.maxOutcomeRecords,
        runtimeMode,
      });
  app.get(provider.jwksPath, createCapabilityHubJwksHandler(provider));
  return {
    async initialize(getServerConfig: ResolveServer): Promise<void> {
      const registrations: Array<CapabilityHubLocalSourceRegistration & { serverName: string }> =
        [];
      // Resolve independent sources together. A disabled optional source must not break startup,
      // but its close-only registration remains available when its configuration still resolves.
      const resolved = await Promise.all(
        settings.sources.map(async (source) => {
          try {
            return {
              source,
              available: true as const,
              config: await getServerConfig(source.serverName),
            };
          } catch (error) {
            if (source.enabled) throw error;
            return { source, available: false as const };
          }
        }),
      );
      for (const item of resolved) {
        const { source } = item;
        if (!item.available) continue;
        if (source.manifest && source.manifest.sourceRevision !== source.sourceRevision) {
          if (!source.enabled) continue;
          throw new Error('Capability Hub Browser manifest revision mismatch');
        }
        const config = item.config;
        if (!config || !isCapabilityHubBrowserConfig(config)) {
          if (!source.enabled) continue;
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
        const registration = { ...source, sourceIdentity: identity, bindings };
        provider.registerSource(registration);
        registrations.push(registration);
      }
      const composition = createCapabilityHubMCPComposition({
        port: provider.port,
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
      app.locals.capabilityHubMCPComposition = createCapabilityHubMCPComposition({
        ...composition,
        recoverBrowserRunCleanup: createBrowserRunRecovery({
          composition,
          sources: registrations,
          resolveServerConfig: getServerConfig,
          allowedDomains: appConfig?.mcpSettings?.allowedDomains,
          allowedAddresses: appConfig?.mcpSettings?.allowedAddresses,
          issueSessionCleanup: provider.port.recoverBrowserSessionCleanup,
        }),
      });
    },
  };
}
