import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { FoundationError } from '../foundation/types';

const id = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const range = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
const group = { groupId: id };
const limit = z.number().int().positive().safe().optional();
export const communityDefinitions = [
  {
    name: 'leaf_get_houses',
    remote: 'get_houses',
    moduleCode: 'MODULE__VISITOR',
    description:
      'Read units/houses in the current authorized community. The source controls response limits; a returned list is not an authoritative community total. Retain unit IDs for member lookup.',
    schema: z.object({ ...group, limit }).strict(),
  },
  {
    name: 'leaf_get_house_members',
    remote: 'get_house_members',
    moduleCode: 'MODULE__VISITOR',
    description:
      'Read resident contacts for a house ID previously returned by leaf_get_houses in this same run and Group. Never use all or guess a house ID. Read-only; does not contact residents.',
    schema: z.object({ ...group, houseId: id, limit }).strict(),
  },
  {
    name: 'leaf_find_houses',
    remote: 'find_houses',
    moduleCode: 'MODULE__VISITOR',
    description:
      'Find a resident unit by exact unit identifier, instead of browsing list pages. Return only houses whose source Group matches the authorized Group. Retain verified house IDs for resident lookup. Read-only.',
    schema: z.object({ ...group, unitId: z.string().trim().min(1), limit }).strict(),
  },
  {
    name: 'leaf_find_house_members',
    remote: 'find_house_members',
    moduleCode: 'MODULE__VISITOR',
    description:
      'Read or find residents within a house previously verified by leaf_find_houses or leaf_get_houses in this same run and Group. Without a query the source returns at most 50 members, not a complete population. Read-only; never sends a message.',
    schema: z
      .object({ ...group, houseId: id, query: z.string().trim().min(1).optional(), limit })
      .strict(),
  },
  {
    name: 'leaf_get_group_users',
    remote: 'get_users_by_group',
    moduleCode: 'MODULE__PMS',
    description:
      'Read users assigned to roles in the authorized Group, optionally by exact role name. Includes names and contact details where returned. This is not necessarily all residents or a complete population count.',
    schema: z.object({ ...group, roleName: z.string().min(1).max(100).optional(), limit }).strict(),
  },
  {
    name: 'leaf_find_group_users_by_role',
    remote: 'find_users_by_group_role',
    moduleCode: 'MODULE__PMS',
    description:
      'Find community work contacts by a partial role name within the authorized Group. Read-only; does not assign work or send messages.',
    schema: z.object({ ...group, query: z.string().min(1).max(100), limit }).strict(),
  },
  {
    name: 'leaf_get_facility_items',
    remote: 'get_eqp_items_by_group',
    moduleCode: 'MODULE__AMENITIES',
    description:
      'Read facility/equipment catalog for the authorized community. Preserve the source fields. Do not invent opening hours, maintenance specifications or ERP motor models absent from the response.',
    schema: z.object({ ...group, limit }).strict(),
  },
  {
    name: 'leaf_get_facility_bookings',
    remote: 'get_eqp_bookings_by_group',
    moduleCode: 'MODULE__AMENITIES',
    description:
      'Read facility bookings for an explicit date-time window in the authorized Group. This does not create, cancel or change bookings. A booking window is not facility opening hours.',
    schema: z
      .object({
        ...group,
        dateFrom: range,
        dateTo: range,
        itemId: z.number().int().positive().safe().optional(),
        limit,
      })
      .strict(),
  },
  {
    name: 'leaf_get_facility_availability',
    remote: 'get_eqp_availability_by_group',
    moduleCode: 'MODULE__AMENITIES',
    description:
      'Read computed facility availability for an explicit date-time window in the authorized Group, optionally one item. Availability is a source observation, not a reservation.',
    schema: z
      .object({
        ...group,
        dateFrom: range,
        dateTo: range,
        itemId: z.number().int().positive().safe().optional(),
        limit,
      })
      .strict(),
  },
] as const;

export function communityUsageSource(moduleCode: string): {
  moduleCode: string;
  actionCode: string;
} {
  if (moduleCode === 'MODULE__VISITOR') {
    return { moduleCode: 'visitor', actionCode: 'visitor_related_turn' };
  }
  if (moduleCode === 'MODULE__AMENITIES') {
    return { moduleCode: 'amenities', actionCode: 'amenities_related_turn' };
  }
  return { moduleCode: 'community', actionCode: 'community_related_turn' };
}

export type CommunityInput = {
  groupId: string;
  limit?: number;
  houseId?: string;
  roleName?: string;
  query?: string;
  unitId?: string;
  dateFrom?: string;
  dateTo?: string;
  itemId?: number;
};
export type CommunityToolPort = (name: string, input: CommunityInput) => Promise<unknown>;

const sourceFailure = z.union([
  z.object({ success: z.literal(false) }),
  z.object({ ok: z.literal(false) }),
]);

function assertSourceText(text: string): void {
  if (text.split(/\r?\n/).some((row) => /^\s*(Error|Failed|Unable)\b/i.test(row))) {
    throw new FoundationError('COMMUNITY_SOURCE_FAILED');
  }
  if (!text.trimStart().startsWith('{')) return;
  let failed: boolean;
  try {
    failed = sourceFailure.safeParse(JSON.parse(text)).success;
  } catch {
    throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
  }
  if (failed) throw new FoundationError('COMMUNITY_SOURCE_FAILED');
}

function houseRows(texts: string[]): string[] {
  if (texts.length === 1 && /^\s*\[\s*\]\s*$/.test(texts[0])) return [];
  const rows = texts.flatMap((text) => text.split(/\r?\n/).filter((row) => row.trim()));
  if (rows.length === 0) throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
  return rows;
}

export function createLeafCommunityTools(invoke: CommunityToolPort) {
  return communityDefinitions.map(({ name, description, schema }) =>
    tool(
      async (input) => {
        try {
          const data = await invoke(name, input);
          const assistantData =
            name === 'leaf_find_houses' &&
            data !== null &&
            typeof data === 'object' &&
            !Array.isArray(data)
              ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'rawResultCount'))
              : data;
          return JSON.stringify({ success: true, data: assistantData });
        } catch (error) {
          return JSON.stringify({
            success: false,
            code: error instanceof FoundationError ? error.code : 'COMMUNITY_TOOL_UNAVAILABLE',
          });
        }
      },
      { name, description, schema },
    ),
  );
}

/** Fixed read allowlist from the live 2026-10-05 catalog; no arbitrary MCP calls. */
export class LeafCommunityReadClient {
  private readonly houses = new Map<string, Set<string>>();
  constructor(
    private readonly endpoint: string,
    private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
  ) {
    const url = new URL(endpoint);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/pms/mcp/ai-tools'
    )
      throw new FoundationError('INVALID_WORK_ENDPOINT');
  }

  async call(name: string, input: CommunityInput): Promise<unknown> {
    const definition = communityDefinitions.find((item) => item.name === name);
    if (!definition) throw new FoundationError('COMMUNITY_TOOL_NOT_ALLOWED');
    input = definition.schema.parse(input);
    const args: Record<string, unknown> = { id_group: Number(input.groupId) };
    if (input.limit !== undefined) args.limit = input.limit;
    if (name === 'leaf_get_house_members' || name === 'leaf_find_house_members') {
      if (!input.houseId || !this.houses.get(input.groupId)?.has(input.houseId))
        throw new FoundationError('HOUSE_SCOPE_NOT_VERIFIED');
      delete args.id_group;
      args.id_house = input.houseId;
    }
    if (name === 'leaf_find_houses') {
      delete args.id_group;
      args.unitid = input.unitId;
    }
    if (name === 'leaf_get_houses') args.id_group = input.groupId;
    if (input.roleName) args.role_name = input.roleName;
    if (input.query) args.query = input.query;
    if (input.dateFrom || input.dateTo) {
      if (!input.dateFrom || !input.dateTo || input.dateFrom >= input.dateTo)
        throw new FoundationError('INVALID_COMMUNITY_DATE_RANGE');
      args.date_from = input.dateFrom;
      args.date_to = input.dateTo;
    }
    if (input.itemId) args.id_item = input.itemId;
    if (name === 'leaf_get_facility_availability') {
      if (input.limit !== undefined) args.item_limit = input.limit;
      delete args.limit;
    }
    const requestId = randomUUID();
    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: requestId,
        method: 'tools/call',
        params: { name: definition.remote, arguments: args },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new FoundationError('COMMUNITY_SOURCE_HTTP_FAILED');
    }
    // Bound the stream before decoding; never allocate an unbounded resident list.
    if (!response.body) throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 512 * 1024) {
          await reader.cancel();
          throw new FoundationError('COMMUNITY_RESPONSE_TOO_LARGE');
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const envelope = JSON.parse(
      new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (
      envelope.jsonrpc !== '2.0' ||
      envelope.id !== requestId ||
      envelope.error ||
      envelope.result?.isError ||
      !Array.isArray(envelope.result?.content) ||
      envelope.result.content.some(
        (item: { type: string; text?: string }) =>
          item.type !== 'text' || typeof item.text !== 'string',
      )
    )
      throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
    let texts: string[] = envelope.result.content.map((item: { text: string }) => item.text);
    let rawResultCount: number | undefined;
    for (const text of texts) assertSourceText(text);
    if (name === 'leaf_find_houses') {
      const owned = new Set(this.houses.get(input.groupId));
      const scopedRows: string[] = [];
      const rawRows = houseRows(texts);
      rawResultCount = rawRows.length;
      for (const row of rawRows) {
        const match =
          /^ID: ([1-9]\d*) \| Unit: .* \| Address: .* \| Status: .* \| id_group: ([1-9]\d*)$/.exec(
            row,
          );
        if (!match) throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
        if (match[2] !== input.groupId) continue;
        owned.add(match[1]);
        scopedRows.push(row);
      }
      this.houses.set(input.groupId, owned);
      texts = scopedRows;
    }
    if (name === 'leaf_get_houses') {
      const owned = new Set(this.houses.get(input.groupId));
      for (const row of houseRows(texts)) {
        const match = /^ID: ([1-9]\d*) \| Unit: .* \| id_group: ([1-9]\d*) \| Status:/.exec(row);
        if (!match) throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
        if (match[2] !== input.groupId) throw new FoundationError('WORK_READ_SCOPE_MISMATCH');
        owned.add(match[1]);
      }
      this.houses.set(input.groupId, owned);
    }
    if (name === 'leaf_get_house_members' || name === 'leaf_find_house_members') {
      for (const row of houseRows(texts)) {
        const match =
          /^ID: ([1-9]\d*) \| id_house: ([1-9]\d*) \| Name: .*? \| Phone: .*? \| Owner: [01] \| Tenant: [01]$/.exec(
            row,
          );
        if (!match) throw new FoundationError('INVALID_COMMUNITY_RESPONSE');
        if (match[2] !== input.houseId) throw new FoundationError('HOUSE_SCOPE_MISMATCH');
      }
    }
    return {
      sourceTool: definition.remote,
      groupId: input.groupId,
      sourceReadAt: new Date().toISOString(),
      completeness: 'bounded_source_response',
      ...(name === 'leaf_get_house_members' || name === 'leaf_find_house_members'
        ? { houseId: input.houseId }
        : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(rawResultCount !== undefined ? { rawResultCount } : {}),
      content: texts,
    };
  }
}
