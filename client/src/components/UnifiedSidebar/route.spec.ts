import { getNextcloudActiveLinkId } from './route';

it.each([
  ['/email', 'leaf-email'],
  ['/email/', 'leaf-email'],
  ['/nextcloud/files', 'nextcloud-files'],
  ['/nextcloud/calendar', 'nextcloud-calendar'],
  ['/c/new', undefined],
])('returns the active Nextcloud sidebar item for %s', (pathname, expected) => {
  expect(getNextcloudActiveLinkId(pathname)).toBe(expected);
});
