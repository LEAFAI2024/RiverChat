/** Only callers with verified metadata may publish a scoped application link. */
export function filexOpenUrl(
  groupId: string,
  resourceId: string,
  path: string,
  name: string,
  directory = false,
): string {
  const query = new URLSearchParams({ projectId: groupId, resourceId, path, fileName: name });
  if (directory) query.set('kind', 'folder');
  return `/files/open?${query}`;
}
