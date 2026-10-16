import { createHash } from 'node:crypto';
import type { RemotePort } from '../mcp/tools';
import { ContactProfileReader, decodeProfileTree, verifyContactProfile } from './profiles';

const at = '2026-10-07T15:40:20.000Z';
const path = 'User_Profile/user-1.md';
const expected = { groupId: '764', leafUserId: '1', path };
const markdown =
  '# User Profile\n\n- Group ID: 764\n- User ID: 1\n\n## Notes\nSynthetic parser fixture.\n';
function envelope(tool: string, payload: object) {
  return {
    sourceTool: tool,
    groupId: '764',
    sourceReadAt: at,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  };
}
function profile(raw = markdown) {
  return {
    ok: true,
    status: 200,
    path,
    used_fallback: false,
    data: raw,
    raw,
    bytes: Buffer.byteLength(raw, 'utf8'),
    sha1: createHash('sha1').update(raw).digest('hex'),
    is_empty: false,
    parse_error: null,
    kind: 'md',
  };
}
function tree(count = 1) {
  return {
    ok: true,
    status: 200,
    group_id: 764,
    path: 'User_Profile',
    count_files: count,
    count_dirs: 1,
    tree: {
      type: 'dir',
      name: 'User_Profile',
      relative: 'User_Profile',
      children: Array.from({ length: count }, (_, i) => ({
        type: 'file',
        name: `user-${i + 1}.md`,
        relative: `User_Profile/user-${i + 1}.md`,
        size: 438,
        modified_at: at,
      })),
    },
  };
}

describe('Wiki Contacts source format observed in the scoped live response', () => {
  test('decodes 695 exact discovered paths without a 100-file cap', () => {
    const decoded = decodeProfileTree(envelope('sop_list_tree', tree(695)), '764');
    expect(decoded.paths).toHaveLength(695);
    expect(decoded.paths[694]).toBe('User_Profile/user-695.md');
  });
  test.each([
    ['ok', false],
    ['status', 403],
    ['group_id', 765],
    ['path', 'SOP'],
    ['count_files', 2],
    ['count_dirs', 2],
  ])('rejects invalid tree %s', (key, value) => {
    expect(() =>
      decodeProfileTree(envelope('sop_list_tree', { ...tree(), [key]: value }), '764'),
    ).toThrow();
  });
  test.each(['User_Profile2/user-1.md', 'User_Profile/../user-1.md', 'SOP/user-1.md'])(
    'rejects tree path %s',
    (relative) => {
      const value = tree();
      value.tree.children[0].relative = relative;
      expect(() => decodeProfileTree(envelope('sop_list_tree', value), '764')).toThrow();
    },
  );
  test('rejects duplicate canonical nodes', () => {
    const value = tree();
    value.tree.children.push(value.tree.children[0]);
    value.count_files = 2;
    expect(() => decodeProfileTree(envelope('sop_list_tree', value), '764')).toThrow();
  });
  test('rejects excessive source nesting before recursive schema traversal', () => {
    interface Folder {
      type: 'dir';
      name: string;
      relative: string;
      children: Folder[];
    }
    const root: Folder = {
      type: 'dir',
      name: 'User_Profile',
      relative: 'User_Profile',
      children: [],
    };
    let current = root;
    for (let depth = 0; depth < 30; depth++) {
      const next: Folder = {
        type: 'dir',
        name: `d${depth}`,
        relative: `${current.relative}/d${depth}`,
        children: [],
      };
      current.children.push(next);
      current = next;
    }
    expect(() =>
      decodeProfileTree(
        envelope('sop_list_tree', { ...tree(0), tree: root, count_dirs: 31 }),
        '764',
      ),
    ).toThrow('WIKI_PROFILE_TREE_INVALID');
  });
  test('verifies explicit body identity and returns unchanged Markdown', () => {
    const verified = verifyContactProfile(envelope('sop_read_file', profile()), expected);
    expect(verified.markdown).toBe(markdown);
    expect(verified.reference).toEqual({
      source: 'wiki',
      scope: 'community',
      ...expected,
      sourceReadAt: at,
      sha1: profile().sha1,
      byteLength: Buffer.byteLength(markdown),
    });
  });
  test.each([
    ['ok', false],
    ['status', 403],
    ['path', 'User_Profile/user-2.md'],
    ['used_fallback', true],
    ['is_empty', true],
    ['parse_error', 'bad'],
    ['kind', 'yaml'],
    ['bytes', 1],
    ['sha1', 'a'.repeat(40)],
    ['data', 'different'],
  ])('rejects altered profile %s', (key, value) => {
    expect(() =>
      verifyContactProfile(envelope('sop_read_file', { ...profile(), [key]: value }), expected),
    ).toThrow();
  });
  test.each(['used_fallback', 'sha1', 'bytes', 'raw', 'data', 'parse_error', 'path'])(
    'rejects missing %s',
    (key) => {
      const value: { [key: string]: unknown } = profile();
      delete value[key];
      expect(() => verifyContactProfile(envelope('sop_read_file', value), expected)).toThrow();
    },
  );
  test.each([
    markdown.replace('- User ID: 1', '- User ID: 2'),
    markdown.replace('- Group ID: 764', '- Group ID: 765'),
    markdown.replace('- User ID: 1', '- User ID: 01'),
    markdown.replace('- User ID: 1', '- User ID: 1\n- User ID: 1'),
    markdown.replace('- User ID: 1', '- User ID: 1\n- User ID: 2'),
    markdown.replace('- Group ID: 764', '- Group ID: 764\n- Group ID: 765'),
    markdown.replace('- User ID: 1', ''),
    markdown.replace('# User Profile', '# Arbitrary note'),
    '# User Profile\n\n## Notes\n- Group ID: 764\n- User ID: 1\n',
  ])('does not bind a guessed/ambiguous/mismatched identity', (raw) => {
    expect(() => verifyContactProfile(envelope('sop_read_file', profile(raw)), expected)).toThrow();
  });
  test.each(['0', '', '01', '9007199254740992'])('rejects invalid expected ID %s', (leafUserId) => {
    expect(() =>
      verifyContactProfile(envelope('sop_read_file', profile()), { ...expected, leafUserId }),
    ).toThrow();
  });
  test('preserves UTF-8 content and validates actual bytes', () => {
    const raw = markdown + '測試內容\n';
    expect(verifyContactProfile(envelope('sop_read_file', profile(raw)), expected).markdown).toBe(
      raw,
    );
  });
  test.each([
    '```text\n- Group ID: 764\n- User ID: 1\n```',
    '~~~\n- Group ID: 764\n- User ID: 1\n~~~',
    '<!--\n- Group ID: 764\n- User ID: 1\n-->',
    '    - Group ID: 764\n    - User ID: 1',
    '- Generated from: <!--\n- Group ID: 764\n- User ID: 1\n-->',
  ])('rejects example/comment identity contexts: %s', (header) => {
    const raw = '# User Profile\n\n' + header + '\n';
    expect(() => verifyContactProfile(envelope('sop_read_file', profile(raw)), expected)).toThrow(
      'WIKI_PROFILE_IDENTITY_INVALID',
    );
  });
  test.each([
    '2026-10-07T15:40:20Z',
    '2026-10-07T15:40:20.0Z',
    '2026-10-07T15:40:20.0000Z',
    '2026-02-30T15:40:20.000Z',
    '2026-10-07T23:40:20.000+08:00',
  ])('rejects noncanonical timestamp consistently: %s', async (sourceReadAt) => {
    const listing = { ...envelope('sop_list_tree', tree()), sourceReadAt };
    const document = { ...envelope('sop_read_file', profile()), sourceReadAt };
    expect(() => decodeProfileTree(listing, '764')).toThrow('WIKI_PROFILE_SOURCE_INVALID');
    expect(() => verifyContactProfile(document, expected)).toThrow('WIKI_PROFILE_SOURCE_INVALID');
    const reader = new ContactProfileReader('764', 'timestamp', async () => listing);
    await expect(reader.discover()).rejects.toThrow('WIKI_PROFILE_SOURCE_INVALID');
  });
  test('rejects malformed or overlarge response without empty success', () => {
    const value = envelope('sop_read_file', profile());
    value.result.content[0].text = '{';
    expect(() => verifyContactProfile(value, expected)).toThrow('WIKI_PROFILE_SOURCE_INVALID');
    value.result.content[0].text = 'x'.repeat(1024 * 1024 + 1);
    expect(() => verifyContactProfile(value, expected)).toThrow('WIKI_PROFILE_RESPONSE_TOO_LARGE');
  });
  test('requires discovered same-run path before read and delegates authorization', async () => {
    const invoke: RemotePort = jest.fn(async (name) =>
      envelope(
        name === 'leaf_sop_list_tree' ? 'sop_list_tree' : 'sop_read_file',
        name === 'leaf_sop_list_tree' ? tree() : profile(),
      ),
    );
    const reader = new ContactProfileReader('764', 'run-1', invoke);
    await expect(reader.read(path, '1')).rejects.toThrow('WIKI_PATH_NOT_DISCOVERED');
    expect(invoke).not.toHaveBeenCalled();
    await expect(reader.discover()).resolves.toEqual([path]);
    await expect(reader.read(path, '1')).resolves.toMatchObject({ reference: expected });
    expect(invoke).toHaveBeenNthCalledWith(1, 'leaf_sop_list_tree', {
      groupId: '764',
      arguments: { path: 'User_Profile' },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'leaf_sop_read_file', {
      groupId: '764',
      arguments: { path },
    });
    const second = new ContactProfileReader('764', 'run-2', invoke);
    await expect(second.read(path, '1')).rejects.toThrow('WIKI_PATH_NOT_DISCOVERED');
  });
  test('does not bypass port source/session failure on either request', async () => {
    const deny: RemotePort = jest.fn(async () => {
      throw Error('SESSION_INVALID');
    });
    await expect(new ContactProfileReader('764', 'deny', deny).discover()).rejects.toThrow(
      'SESSION_INVALID',
    );
    let calls = 0;
    const revoke: RemotePort = async () => {
      if (++calls === 1) return envelope('sop_list_tree', tree());
      throw Error('WIKI_SOURCE_DENIED');
    };
    const reader = new ContactProfileReader('764', 'revoke', revoke);
    await reader.discover();
    await expect(reader.read(path, '1')).rejects.toThrow('WIKI_SOURCE_DENIED');
  });
});
