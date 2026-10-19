import type { CommunityResidentLookup } from 'librechat-data-provider';
import type { CommunityInput } from '../work/community-tools';
import { FoundationError } from '../foundation/types';

type SourceRead = (name: string, input: CommunityInput) => Promise<unknown>;
type SourceResult = {
  sourceTool: string;
  groupId: string;
  sourceReadAt: string;
  completeness: string;
  content: string[];
  rawResultCount?: number;
};

const houseSearchLimit = 50;

function isCanonicalSourceTimestamp(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function result(value: unknown, tool: string, groupId: string): SourceResult {
  if (!value || typeof value !== 'object') throw new FoundationError('CONTACTS_SOURCE_INVALID');
  const row = value as Partial<SourceResult>;
  if (
    row.sourceTool !== tool ||
    row.groupId !== groupId ||
    row.completeness !== 'bounded_source_response' ||
    typeof row.sourceReadAt !== 'string' ||
    !isCanonicalSourceTimestamp(row.sourceReadAt) ||
    !Array.isArray(row.content) ||
    !row.content.every((text) => typeof text === 'string')
  )
    throw new FoundationError('CONTACTS_SOURCE_INVALID');
  if (
    tool === 'find_houses' &&
    (typeof row.rawResultCount !== 'number' ||
      !Number.isSafeInteger(row.rawResultCount) ||
      row.rawResultCount < 0)
  )
    throw new FoundationError('CONTACTS_SOURCE_INVALID');
  return row as SourceResult;
}

function lines(content: string[]): string[] {
  // The source adapter legitimately returns no text blocks when a successful
  // query has no rows. Callers still decide whether that empty result is
  // sufficient evidence for their operation.
  if (content.length === 0) return [];
  if (content.length === 1 && /^\s*\[\s*\]\s*$/.test(content[0])) return [];
  const rows = content.flatMap((text) => text.split(/\r?\n/).filter((row) => row.trim()));
  if (!rows.length) throw new FoundationError('CONTACTS_SOURCE_INVALID');
  return rows;
}

/** The remote catalog has no pagination; this deliberately never claims full Group coverage. */
export async function lookupCommunityResidents(
  read: SourceRead,
  groupId: string,
  unitId: string,
): Promise<CommunityResidentLookup> {
  if (!/^[1-9]\d*$/.test(groupId) || !Number.isSafeInteger(Number(groupId)))
    throw new FoundationError('CONTACTS_GROUP_INVALID');
  const exactUnit = unitId.trim();
  if (!exactUnit || exactUnit.length > 100) throw new FoundationError('CONTACTS_UNIT_INVALID');
  const houses = result(
    await read('leaf_find_houses', { groupId, unitId: exactUnit, limit: houseSearchLimit }),
    'find_houses',
    groupId,
  );
  const houseIds = lines(houses.content).map((row) => {
    const match =
      /^ID: ([1-9]\d*) \| Unit: (.*?) \| Address: .* \| Status: .* \| id_group: ([1-9]\d*)$/.exec(
        row,
      );
    if (!match || match[2] !== exactUnit || match[3] !== groupId)
      throw new FoundationError('CONTACTS_HOUSE_SCOPE_INVALID');
    return match[1];
  });
  // The source response is bounded, and its adapter filters other Groups after
  // the upstream limit has been applied. An empty scoped result therefore does
  // not prove that this unit is absent from the Group.
  if (!houseIds.length) throw new FoundationError('CONTACTS_SOURCE_COVERAGE_INSUFFICIENT');
  if (houses.rawResultCount === undefined || houses.rawResultCount >= houseSearchLimit)
    throw new FoundationError('CONTACTS_SOURCE_COVERAGE_INSUFFICIENT');
  if (houseIds.length !== 1) throw new FoundationError('CONTACTS_HOUSE_NOT_UNIQUE');
  const houseId = houseIds[0];
  const members = result(
    await read('leaf_find_house_members', { groupId, houseId, limit: 50 }),
    'find_house_members',
    groupId,
  );
  const seen = new Set<string>();
  const items = lines(members.content).map((row) => {
    const match =
      /^ID: ([1-9]\d*) \| id_house: ([1-9]\d*) \| Name: (.*?) \| Phone: (.*?) \| Owner: ([01]) \| Tenant: ([01])$/.exec(
        row,
      );
    if (!match || match[2] !== houseId || seen.has(match[1]))
      throw new FoundationError('CONTACTS_MEMBER_SCOPE_INVALID');
    seen.add(match[1]);
    return {
      memberId: match[1],
      houseId,
      ...(match[3].trim() ? { name: match[3].trim() } : {}),
      ...(match[4].trim() ? { phone: match[4].trim() } : {}),
      isOwner: match[5] === '1',
      isTenant: match[6] === '1',
    };
  });
  if (items.length > 50) throw new FoundationError('CONTACTS_SOURCE_INVALID');
  return {
    groupId,
    houseId,
    unitId: exactUnit,
    sourceReadAt: members.sourceReadAt,
    sourceLimit: 50,
    coverage: 'bounded_source_response',
    items,
  };
}
