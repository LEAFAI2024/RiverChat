import type { ProjectRiverchatSetting } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export interface AvailableProject {
  groupId: string;
  name: string;
}

export interface AvailableProjectDependencies {
  listRiverchatSettings: (tenantId: string) => Promise<ProjectRiverchatSetting[]>;
  listProjectNames: (tenantId: string) => Promise<Array<{ groupId: string; name: string }>>;
  verifyDirectoryProjectAccess: (input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    groupId: string;
    requireIdentity: true;
  }) => Promise<boolean>;
}

/** Returns only tenant Projects that are enabled for RiverChat and currently authorized. */
export function createAvailableProjectLister(dependencies: AvailableProjectDependencies) {
  return async (context: AuthContext): Promise<AvailableProject[]> => {
    let settings: ProjectRiverchatSetting[];
    try {
      settings = await dependencies.listRiverchatSettings(context.tenantId);
    } catch {
      throw new FoundationError('PROJECT_ACCESS_UNAVAILABLE');
    }

    const enabledGroupIds = [
      ...new Set(
        settings.filter((setting) => setting.enabled === true).map((setting) => setting.groupId),
      ),
    ];
    if (enabledGroupIds.length === 0) return [];

    let names = new Map<string, string>();
    try {
      names = new Map(
        (await dependencies.listProjectNames(context.tenantId)).map((project) => [
          project.groupId,
          project.name,
        ]),
      );
    } catch {
      throw new FoundationError('PROJECT_ACCESS_UNAVAILABLE');
    }

    try {
      const accessResults: Array<{ groupId: string; allowed: boolean }> = [];
      for (let index = 0; index < enabledGroupIds.length; index += 10) {
        const batch = enabledGroupIds.slice(index, index + 10);
        accessResults.push(
          ...(await Promise.all(
            batch.map(async (groupId) => ({
              groupId,
              allowed: await dependencies.verifyDirectoryProjectAccess({
                tenantId: context.tenantId,
                riverUserId: context.riverUserId,
                leafUserId: context.leafUserId,
                groupId,
                requireIdentity: true,
              }),
            })),
          )),
        );
      }
      return accessResults
        .filter((result) => result.allowed)
        .map(({ groupId }) => ({
          groupId,
          name: names.get(groupId) || groupId,
        }))
        .sort(
          (left, right) =>
            left.name.localeCompare(right.name) || left.groupId.localeCompare(right.groupId),
        );
    } catch {
      // A partial roster could hide a service outage or present a misleading project list.
      throw new FoundationError('PROJECT_ACCESS_UNAVAILABLE');
    }
  };
}
