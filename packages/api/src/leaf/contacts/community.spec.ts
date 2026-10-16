import type { CommunityContactsSource } from './community';
import { parseCommunityContacts } from './community';

/** Synthetic declared fixtures exercise the parser, not a live API receipt. */
const row = {
  id_user: 17,
  legalname: '  Synthetic Person  ',
  email: ' person@example.test ',
  phonenumber: ' +60 123 456 ',
  roles: [{ id_role: 3, role_name: ' Committee Member ' }],
};
const source = (rows: unknown = [row]): CommunityContactsSource => ({
  sourceTool: 'get_users_by_group',
  groupId: '764',
  sourceReadAt: '2026-10-07T09:37:28.812Z',
  completeness: 'bounded_source_response',
  limit: 200,
  content: [JSON.stringify(rows)],
});

describe('parseCommunityContacts', () => {
  it('preserves source strings, numeric identities and bounded provenance', () => {
    expect(parseCommunityContacts(source(), '764')).toEqual({
      sourceTool: 'get_users_by_group',
      groupId: '764',
      sourceReadAt: '2026-10-07T09:37:28.812Z',
      sourceLimit: 200,
      coverage: 'bounded_source_response',
      items: [
        {
          source: 'pms',
          scope: 'community',
          groupId: '764',
          leafUserId: '17',
          legalName: row.legalname,
          email: row.email,
          phone: row.phonenumber,
          roles: [{ roleId: '3', name: row.roles[0].role_name }],
        },
      ],
    });
  });

  it.each([101, 200])('accepts %i rows without a first-100 truncation', (count) => {
    const rows = Array.from({ length: count }, (_, index) => ({ ...row, id_user: index + 1 }));
    const result = parseCommunityContacts(source(rows), '764');
    expect(result.items).toHaveLength(count);
    expect(result.items[count - 1].leafUserId).toBe(String(count));
  });

  it('omits absent or blank optional contacts without merging same-name users', () => {
    const result = parseCommunityContacts(
      source([
        { id_user: 1, roles: [] },
        { id_user: 2, legalname: ' ', email: '', phonenumber: '\t', roles: [] },
        { ...row, id_user: 3 },
        { ...row, id_user: 4 },
      ]),
      '764',
    );
    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toEqual({
      source: 'pms',
      scope: 'community',
      groupId: '764',
      leafUserId: '1',
      roles: [],
    });
    expect(result.items[1]).toEqual({
      source: 'pms',
      scope: 'community',
      groupId: '764',
      leafUserId: '2',
      roles: [],
    });
  });

  it('accepts an explicitly returned empty array', () => {
    expect(parseCommunityContacts(source([]), '764').items).toEqual([]);
  });

  it('omits explicit null phone without supplying a contact value', () => {
    const result = parseCommunityContacts(source([{ ...row, phonenumber: null }]), '764');
    expect(result.items[0]).not.toHaveProperty('phone');
    expect(result.items[0].legalName).toBe(row.legalname);
    expect(result.items[0].email).toBe(row.email);
  });

  it.each(['17', undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, true])(
    'rejects invalid user identity %p',
    (id_user) => {
      expect(() => parseCommunityContacts(source([{ ...row, id_user }]), '764')).toThrow(
        'CONTACTS_SOURCE_INVALID',
      );
    },
  );

  it.each(['3', undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid role identity %p',
    (id_role) => {
      expect(() =>
        parseCommunityContacts(
          source([{ ...row, roles: [{ id_role, role_name: 'Role' }] }]),
          '764',
        ),
      ).toThrow('CONTACTS_SOURCE_INVALID');
    },
  );

  it.each([
    null,
    {},
    'user',
    { ...row, roles: null },
    { ...row, roles: undefined },
    { ...row, roles: [{}] },
    { ...row, roles: [{ id_role: 3, role_name: ' ' }] },
    { ...row, email: null },
    { ...row, phonenumber: 123 },
    { ...row, legalname: false },
  ])('rejects malformed row %p', (value) => {
    expect(() => parseCommunityContacts(source([value]), '764')).toThrow('CONTACTS_SOURCE_INVALID');
  });

  it('rejects duplicate users and repeated role IDs, including conflicting labels', () => {
    expect(() => parseCommunityContacts(source([row, row]), '764')).toThrow(
      'CONTACTS_DUPLICATE_USER',
    );
    expect(() =>
      parseCommunityContacts(source([{ ...row, roles: [row.roles[0], row.roles[0]] }]), '764'),
    ).toThrow('CONTACTS_DUPLICATE_ROLE');
    expect(() =>
      parseCommunityContacts(
        source([{ ...row, roles: [row.roles[0], { id_role: 3, role_name: 'Other' }] }]),
        '764',
      ),
    ).toThrow('CONTACTS_DUPLICATE_ROLE');
  });

  it.each([
    null,
    {},
    { ...source(), sourceTool: 'find_users_by_group_role' },
    { ...source(), completeness: 'complete' },
    { ...source(), limit: undefined },
    { ...source(), limit: 201 },
    { ...source(), limit: 0 },
    { ...source(), limit: '200' },
    { ...source(), limit: 1.5 },
    { ...source(), groupId: 764 },
    { ...source(), groupId: '0764' },
    { ...source(), sourceReadAt: 'yesterday' },
    { ...source(), sourceReadAt: '2026-02-30T09:37:28.812Z' },
    { ...source(), sourceReadAt: null },
    { ...source(), content: [] },
    { ...source(), content: ['[]', '[]'] },
    { ...source(), content: [null] },
    { ...source(), isError: true },
    { ...source(), success: false },
  ])('rejects invalid or failed source envelope %p', (value) => {
    expect(() => parseCommunityContacts(value, '764')).toThrow('CONTACTS_SOURCE_INVALID');
  });

  it.each([
    'Error: failed',
    'Failed to fetch',
    '',
    '{',
    '{}',
    'null',
    '{"success":false}',
    '{"ok":false}',
    '{"error":"denied"}',
  ])('rejects source error or non-array content %p without empty fallback', (text) => {
    expect(() => parseCommunityContacts({ ...source(), content: [text] }, '764')).toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
  });

  it('rejects content above 512 KiB using UTF-8 bytes', () => {
    const content = JSON.stringify([{ ...row, legalname: '中'.repeat(180000) }]);
    expect(() => parseCommunityContacts({ ...source(), content: [content] }, '764')).toThrow(
      'CONTACTS_SOURCE_INVALID',
    );
  });

  it('rejects rows exceeding the requested limit', () => {
    expect(() =>
      parseCommunityContacts({ ...source([row, { ...row, id_user: 18 }]), limit: 1 }, '764'),
    ).toThrow('CONTACTS_SOURCE_INVALID');
    const rows = Array.from({ length: 201 }, (_, index) => ({ ...row, id_user: index + 1 }));
    expect(() => parseCommunityContacts(source(rows), '764')).toThrow('CONTACTS_SOURCE_INVALID');
  });

  it('rejects a stale response after the selected Group changes', () => {
    expect(() => parseCommunityContacts(source(), '765')).toThrow('CONTACTS_GROUP_MISMATCH');
  });

  it.each(['', '0', '-1', '0764', '9007199254740992'])(
    'rejects invalid expected Group %p',
    (group) => {
      expect(() => parseCommunityContacts(source(), group)).toThrow('CONTACTS_GROUP_INVALID');
    },
  );
});
