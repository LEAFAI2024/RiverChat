import { configSchema } from 'librechat-data-provider';
import { ProjectServicesError } from '@librechat/data-schemas';
import type { ProjectFilexResource } from '@librechat/data-schemas';
import type { z } from 'zod';
import { resolveHostnameSSRF } from '../../auth/domain';

type FilexConfig = z.infer<typeof configSchema.shape.filex>;

export async function validateEffectiveFilexResources(
  baseConfig: FilexConfig,
  tenantId: string,
  managedResources: ProjectFilexResource[],
): Promise<void> {
  const managedGroupIds = new Set(managedResources.map((resource) => resource.groupId));
  let effectiveConfig: FilexConfig;
  try {
    effectiveConfig = configSchema.shape.filex.parse({
      ...baseConfig,
      resources: [
        ...baseConfig.resources.filter(
          (resource) => resource.tenantId !== tenantId || !managedGroupIds.has(resource.groupId),
        ),
        ...managedResources,
      ],
    });
  } catch {
    throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
  }
  await validateRuntimeEndpointRules(effectiveConfig);
}

async function validateRuntimeEndpointRules(config: FilexConfig): Promise<void> {
  for (const resource of config.resources) {
    const base = new URL(resource.serverUrl);
    if (base.username || base.password || base.search || base.hash)
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    const port = base.port || (base.protocol === 'https:' ? '443' : '80');
    const trustedLocal = config.allowedAddresses.includes(`${base.hostname}:${port}`);
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && trustedLocal))
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    if (await resolveHostnameSSRF(base.hostname, config.allowedAddresses, port))
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
  }
}
