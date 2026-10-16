import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { ContactProfileDocument } from 'librechat-data-provider';
import type { RemotePort } from '../mcp/tools';
import { WikiPathDiscoveryLedger } from './discovery';
import { FoundationError } from '../foundation/types';

const id = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const text = z.string().refine((value) => !value.includes('\0'));
const nonemptyText = z
  .string()
  .min(1)
  .refine((value) => !value.includes('\0'));
const source = z.object({
  sourceTool: z.string(),
  groupId: id,
  sourceReadAt: z
    .string()
    .refine(
      (value) =>
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString() === value,
    ),
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text })).length(1),
  }),
});
const file = z.object({ type: z.literal('file'), name: nonemptyText, relative: nonemptyText });
const node = z.discriminatedUnion('type', [
  file,
  z.object({
    type: z.literal('dir'),
    name: nonemptyText,
    relative: nonemptyText,
    children: z.array(z.unknown()),
  }),
]);
type TreeNode = z.infer<typeof node>;
const treeSchema = z.object({
  ok: z.literal(true),
  status: z.literal(200),
  group_id: z.number().int().positive().safe(),
  path: z.literal('User_Profile'),
  tree: node,
  count_files: z.number().int().nonnegative().safe(),
  count_dirs: z.number().int().nonnegative().safe(),
});
const profileSchema = z.object({
  ok: z.literal(true),
  status: z.literal(200),
  path: nonemptyText,
  used_fallback: z.literal(false),
  data: text,
  raw: text,
  bytes: z.number().int().positive().safe(),
  sha1: z.string().regex(/^[a-f0-9]{40}$/),
  is_empty: z.literal(false),
  parse_error: z.null(),
  kind: z.literal('md'),
});
const maxBytes = 1024 * 1024;

function decode(value: unknown, tool: 'sop_list_tree' | 'sop_read_file', groupId: string) {
  const parsed = source.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.result.isError ||
    parsed.data.sourceTool !== tool ||
    parsed.data.groupId !== groupId
  )
    throw new FoundationError('WIKI_PROFILE_SOURCE_INVALID');
  const content = parsed.data.result.content[0].text;
  if (Buffer.byteLength(content, 'utf8') > maxBytes)
    throw new FoundationError('WIKI_PROFILE_RESPONSE_TOO_LARGE');
  try {
    return { payload: JSON.parse(content) as unknown, sourceReadAt: parsed.data.sourceReadAt };
  } catch {
    throw new FoundationError('WIKI_PROFILE_SOURCE_INVALID');
  }
}

export function decodeProfileTree(
  value: unknown,
  groupId: string,
): {
  paths: string[];
  sourceReadAt: string;
} {
  if (!id.safeParse(groupId).success) throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
  const decoded = decode(value, 'sop_list_tree', groupId);
  const parsed = treeSchema.safeParse(decoded.payload);
  if (
    !parsed.success ||
    String(parsed.data.group_id) !== groupId ||
    parsed.data.tree.type !== 'dir' ||
    parsed.data.tree.relative !== 'User_Profile'
  )
    throw new FoundationError('WIKI_PROFILE_TREE_INVALID');
  const paths: string[] = [];
  const seen = new Set<string>();
  let directories = 0;
  const visit = (item: TreeNode, parent: string | undefined, depth: number) => {
    if (
      depth > 16 ||
      seen.size >= 16384 ||
      seen.has(item.relative) ||
      item.name !== item.name.trim() ||
      item.name === '.' ||
      item.name === '..' ||
      /\p{Cc}/u.test(item.name) ||
      item.name.includes('/') ||
      item.name.includes('\\') ||
      item.relative !== (parent === undefined ? 'User_Profile' : `${parent}/${item.name}`)
    )
      throw new FoundationError('WIKI_PROFILE_TREE_INVALID');
    seen.add(item.relative);
    if (item.type === 'file') {
      paths.push(item.relative);
      return;
    }
    directories++;
    for (const child of item.children) {
      const parsedChild = node.safeParse(child);
      if (!parsedChild.success) throw new FoundationError('WIKI_PROFILE_TREE_INVALID');
      visit(parsedChild.data, item.relative, depth + 1);
    }
  };
  visit(parsed.data.tree, undefined, 0);
  if (parsed.data.count_files !== paths.length || parsed.data.count_dirs !== directories)
    throw new FoundationError('WIKI_PROFILE_TREE_INVALID');
  return { paths, sourceReadAt: decoded.sourceReadAt };
}

export function verifyContactProfile(
  value: unknown,
  expected: { groupId: string; leafUserId: string; path: string },
): ContactProfileDocument {
  if (!id.safeParse(expected.groupId).success || !id.safeParse(expected.leafUserId).success)
    throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
  const decoded = decode(value, 'sop_read_file', expected.groupId);
  const parsed = profileSchema.safeParse(decoded.payload);
  if (!parsed.success) throw new FoundationError('WIKI_PROFILE_SOURCE_INVALID');
  const profile = parsed.data;
  if (
    profile.path !== expected.path ||
    profile.data !== profile.raw ||
    Buffer.byteLength(profile.raw, 'utf8') !== profile.bytes ||
    createHash('sha1').update(profile.raw, 'utf8').digest('hex') !== profile.sha1
  )
    throw new FoundationError('WIKI_PROFILE_CONTENT_MISMATCH');
  const lines = profile.raw.split(/\r?\n/);
  if (lines[0] !== '# User Profile') throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
  const header: string[] = [];
  for (const line of lines.slice(1)) {
    if (/^#+\s/.test(line)) break;
    // The observed identity header is a flat metadata list, not arbitrary
    // Markdown. Reject examples/comments instead of interpreting them as IDs.
    if (line.trim() && (!/^- /.test(line) || /<!--|-->/.test(line)))
      throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
    header.push(line);
  }
  const groups = header.filter((line) => /^- Group ID:/.test(line));
  const users = header.filter((line) => /^- User ID:/.test(line));
  if (
    groups.length !== 1 ||
    users.length !== 1 ||
    !/^- Group ID: [1-9]\d*$/.test(groups[0]) ||
    !/^- User ID: [1-9]\d*$/.test(users[0])
  )
    throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
  if (
    groups[0] !== `- Group ID: ${expected.groupId}` ||
    users[0] !== `- User ID: ${expected.leafUserId}`
  )
    throw new FoundationError('WIKI_PROFILE_IDENTITY_MISMATCH');
  return {
    reference: {
      source: 'wiki',
      scope: 'community',
      groupId: expected.groupId,
      leafUserId: expected.leafUserId,
      path: profile.path,
      sourceReadAt: decoded.sourceReadAt,
      sha1: profile.sha1,
      byteLength: profile.bytes,
    },
    markdown: profile.raw,
  };
}

/** The port must perform existing native and source authorization on each call. */
export class ContactProfileReader {
  private readonly ledger: WikiPathDiscoveryLedger;
  constructor(
    private readonly groupId: string,
    private readonly runId: string,
    private readonly invoke: RemotePort,
  ) {
    this.ledger = new WikiPathDiscoveryLedger({ groupId, runId });
  }

  async discover(): Promise<string[]> {
    const response = await this.invoke('leaf_sop_list_tree', {
      groupId: this.groupId,
      arguments: { path: 'User_Profile' },
    });
    const decoded = decodeProfileTree(response, this.groupId);
    this.ledger.ingestDecodedPaths({
      groupId: this.groupId,
      runId: this.runId,
      sourceTool: 'sop_list_tree',
      sourceReadAt: decoded.sourceReadAt,
      listingPath: 'User_Profile',
      canonicalPaths: decoded.paths,
    });
    return decoded.paths;
  }

  async read(path: string, leafUserId: string): Promise<ContactProfileDocument> {
    this.ledger.assertDiscoveredRead({ groupId: this.groupId, runId: this.runId, path });
    if (!id.safeParse(leafUserId).success)
      throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
    const response = await this.invoke('leaf_sop_read_file', {
      groupId: this.groupId,
      arguments: { path },
    });
    return verifyContactProfile(response, { groupId: this.groupId, leafUserId, path });
  }
}
