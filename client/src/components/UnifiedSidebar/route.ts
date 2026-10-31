export function getNextcloudActiveLinkId(pathname: string): string | undefined {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/email') return 'leaf-email';
  if (normalizedPath === '/nextcloud/files') return 'nextcloud-files';
  if (normalizedPath === '/nextcloud/calendar') return 'nextcloud-calendar';
  return undefined;
}
