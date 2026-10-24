export function getNextcloudActiveLinkId(pathname: string): string | undefined {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/nextcloud/email') return 'nextcloud-email';
  if (normalizedPath === '/nextcloud/files') return 'nextcloud-files';
  if (normalizedPath === '/nextcloud/calendar') return 'nextcloud-calendar';
  return undefined;
}
