jest.mock('~/hooks/Roles/useHasAccess', () => () => true);

import { validateProjectInviteePage } from './projectContacts';

const page = {
  groupId: '764',
  items: [
    { userId: 'aaaaaaaaaaaaaaaaaaaaaaaa', displayName: 'Ee Lin', email: 'elin@example.test' },
  ],
  coverage: 'complete' as const,
  hasMore: false,
  nextCursor: null,
};

test('accepts only a page scoped to its requested project', () => {
  expect(validateProjectInviteePage(page, '764')).toEqual(page);
  expect(() => validateProjectInviteePage(page, '765')).toThrow('PROJECT_CONTACTS_PAGE_INVALID');
});

test('rejects duplicate users, repeated cursors, and inconsistent pagination state', () => {
  expect(() =>
    validateProjectInviteePage({ ...page, items: [...page.items, ...page.items] }, '764'),
  ).toThrow('PROJECT_CONTACTS_PAGE_INVALID');
  expect(() => validateProjectInviteePage({ ...page, hasMore: true }, '764')).toThrow(
    'PROJECT_CONTACTS_PAGE_INVALID',
  );
  expect(() =>
    validateProjectInviteePage({ ...page, hasMore: true, nextCursor: 'next' }, '764', 'next'),
  ).toThrow('PROJECT_CONTACTS_PAGE_INVALID');
});
