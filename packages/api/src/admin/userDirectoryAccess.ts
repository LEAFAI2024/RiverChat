import type { AdministrationAccess, AdministrationScope } from '@librechat/data-schemas';

export class UserDirectoryAccessDenied extends Error {
  readonly code = 'USER_DIRECTORY_SCOPE_REQUIRED';
  constructor() {
    super('USER_DIRECTORY_SCOPE_REQUIRED');
  }
}

export function createUserDirectoryAccess(deps: {
  readAdministrationAccess: (userId: string) => Promise<AdministrationAccess>;
  listProjectMemberUserIds: (scopes: readonly AdministrationScope[]) => Promise<readonly string[]>;
  listCompanyMemberUserIds: (scopes: readonly AdministrationScope[]) => Promise<readonly string[]>;
}): (userId: string) => Promise<readonly string[] | null> {
  return async (userId: string): Promise<readonly string[] | null> => {
    if (!/^[a-f\d]{24}$/i.test(userId)) throw new Error('AUTHENTICATED_USER_REQUIRED');
    const access = await deps.readAdministrationAccess(userId);
    if (access.userId !== userId) throw new Error('USER_DIRECTORY_AUTHORITY_MISMATCH');
    if (access.isOwner) return null;
    const scopes = access.assignments.filter((scope) => scope.active);
    if (scopes.length === 0) throw new UserDirectoryAccessDenied();
    const projectScopes = scopes.filter((scope) => scope.scopeType === 'project');
    const companyScopes = scopes.filter((scope) => scope.scopeType === 'company');
    const memberGroups = await Promise.all([
      projectScopes.length > 0 ? deps.listProjectMemberUserIds(projectScopes) : Promise.resolve([]),
      companyScopes.length > 0 ? deps.listCompanyMemberUserIds(companyScopes) : Promise.resolve([]),
    ]);
    const members = memberGroups.flat();
    if (members.some((id) => !/^[a-f\d]{24}$/i.test(id)))
      throw new Error('USER_DIRECTORY_ID_INVALID');
    return [...new Set([userId, ...members])];
  };
}

export function createUserProjectDirectoryAccess(deps: {
  readAdministrationAccess: (userId: string) => Promise<AdministrationAccess>;
  listUserProjects: (
    userId: string,
  ) => Promise<readonly (AdministrationScope & { name: string })[]>;
}) {
  return async (
    actorUserId: string,
    targetUserId: string,
  ): Promise<readonly { groupId: string; name: string }[]> => {
    const access = await deps.readAdministrationAccess(actorUserId);
    if (access.userId !== actorUserId) throw new Error('USER_DIRECTORY_AUTHORITY_MISMATCH');
    const projects = await deps.listUserProjects(targetUserId);
    return projects
      .filter(
        (project) =>
          access.isOwner ||
          access.assignments.some(
            (scope) =>
              scope.active &&
              scope.scopeType === 'project' &&
              scope.tenantId === project.tenantId &&
              scope.scopeId === project.scopeId,
          ),
      )
      .map((project) => ({ groupId: project.scopeId, name: project.name }));
  };
}
