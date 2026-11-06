import { getActiveRouteLinkId } from './route';

it.each([
  ['/email', 'leaf-email'],
  ['/email/', 'leaf-email'],
  ['/nextcloud/files', 'nextcloud-files'],
  ['/nextcloud/calendar', 'nextcloud-calendar'],
  ['/tasks/764/2061', 'leaf-tasks'],
  ['/tasksXYZ', undefined],
  ['/work-orders/764/1164', 'leaf-work-orders'],
  ['/contacts/', 'leaf-contacts'],
  ['/whatsapp', 'leaf-whatsapp'],
  ['/c/new', undefined],
])('returns the active sidebar item for %s', (pathname, expected) => {
  expect(getActiveRouteLinkId(pathname)).toBe(expected);
});
