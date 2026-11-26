import type { IRole } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';

export type BrowserRole = Pick<IRole, 'permissions'>;

export type BrowserRoleReader = {
  getRoleByName?: (roleName: string) => Promise<BrowserRole | null>;
  getRoleForRequest?: (req: ServerRequest, roleName: string) => Promise<BrowserRole | null>;
};

export function hasBrowserRoleReader(reader: BrowserRoleReader): boolean {
  return reader.getRoleForRequest != null || reader.getRoleByName != null;
}

export async function readBrowserRole(
  reader: BrowserRoleReader,
  req: ServerRequest,
): Promise<BrowserRole | null> {
  const roleName = req.user?.role;
  if (typeof roleName !== 'string' || !roleName.trim()) return null;
  if (req.user?.provider === 'leaf') {
    if (!reader.getRoleForRequest) throw new Error('BROWSER_ROLE_SCOPE_UNAVAILABLE');
    return reader.getRoleForRequest(req, roleName);
  }
  if (reader.getRoleForRequest) return reader.getRoleForRequest(req, roleName);
  return (await reader.getRoleByName?.(roleName)) ?? null;
}
