import { getNextcloudActiveLinkId } from './route';

it.each([
  ['/nextcloud/email', 'nextcloud-email'],
  ['/nextcloud/files', 'nextcloud-files'],
  ['/c/new', undefined],
])('returns the active Nextcloud sidebar item for %s', (pathname, expected) => {
  expect(getNextcloudActiveLinkId(pathname)).toBe(expected);
});
