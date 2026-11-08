export function getActiveRouteLinkId(pathname: string): string | undefined {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/email') return 'leaf-email';
  if (normalizedPath === '/files') return 'filex-files';
  if (normalizedPath === '/nextcloud/files') return 'nextcloud-files';
  if (normalizedPath === '/nextcloud/calendar') return 'nextcloud-calendar';
  if (normalizedPath === '/tasks' || normalizedPath.startsWith('/tasks/')) return 'leaf-tasks';
  if (normalizedPath === '/work-orders' || normalizedPath.startsWith('/work-orders/'))
    return 'leaf-work-orders';
  if (normalizedPath === '/todos') return 'leaf-todos';
  if (normalizedPath === '/notebook') return 'leaf-notebook';
  if (normalizedPath === '/contacts') return 'leaf-contacts';
  if (normalizedPath === '/whatsapp' || normalizedPath.startsWith('/whatsapp/'))
    return 'leaf-whatsapp';
  if (normalizedPath === '/insights' || normalizedPath.startsWith('/insights/')) return 'insights';
  return undefined;
}
