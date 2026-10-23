export function getNextcloudActiveLinkId(pathname: string): string | undefined {
  if (pathname === '/nextcloud/email') return 'nextcloud-email';
  if (pathname === '/nextcloud/files') return 'nextcloud-files';
  return undefined;
}
