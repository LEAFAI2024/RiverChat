import { Buffer } from 'node:buffer';
import type { RemoteInput } from '../mcp/tools';
import { FoundationError } from '../foundation/types';

export const WIKI_DISCOVERY_LIMITS = Object.freeze({
  maxBytes: 1024 * 1024,
  maxPaths: 16384,
  maxListings: 1024,
  maxRunIdBytes: 256,
  maxMetadataBytes: 4096,
});

export interface WikiDiscoveryScope extends Readonly<Pick<RemoteInput, 'groupId'>> {
  readonly runId: string;
}

/** Caller must decode a successful sop_list_tree result; this is not a server payload schema. */
export interface DecodedWikiPathListing extends WikiDiscoveryScope {
  readonly sourceTool: 'sop_list_tree';
  readonly sourceReadAt: string;
  readonly listingPath?: string;
  readonly canonicalPaths: readonly string[];
}

export interface WikiReadPath extends WikiDiscoveryScope {
  readonly path: string;
}

export type WikiPathDiscoveryEvidence = Readonly<
  Omit<DecodedWikiPathListing, 'canonicalPaths'> & { path: string }
>;

type WikiListingEvidence = Readonly<Omit<DecodedWikiPathListing, 'canonicalPaths'>>;

function assertScope(scope: WikiDiscoveryScope): void {
  if (
    !scope ||
    typeof scope.groupId !== 'string' ||
    !/^[1-9]\d*$/.test(scope.groupId) ||
    !Number.isSafeInteger(Number(scope.groupId)) ||
    typeof scope.runId !== 'string' ||
    !scope.runId ||
    scope.runId !== scope.runId.trim() ||
    /\p{Cc}/u.test(scope.runId) ||
    Buffer.byteLength(scope.runId, 'utf8') > WIKI_DISCOVERY_LIMITS.maxRunIdBytes
  ) {
    throw new FoundationError('WIKI_DISCOVERY_SCOPE_INVALID');
  }
}

function assertCanonicalPath(path: string): void {
  if (
    typeof path !== 'string' ||
    !path ||
    Buffer.byteLength(path, 'utf8') > WIKI_DISCOVERY_LIMITS.maxBytes ||
    path !== path.trim() ||
    /\\|\p{Cc}/u.test(path) ||
    /^[A-Za-z]:/.test(path) ||
    path.split('/').some((segment) => !segment.trim() || segment === '.' || segment === '..')
  ) {
    throw new FoundationError('WIKI_DISCOVERY_PATH_INVALID');
  }
}

/** Run-local navigation provenance only. Membership, permissions and source reads stay with callers. */
export class WikiPathDiscoveryLedger {
  private readonly groupId: string;
  private readonly runId: string;
  private readonly paths = new Map<string, WikiListingEvidence>();
  private bytes: number;
  private listings = 0;

  constructor(scope: WikiDiscoveryScope) {
    assertScope(scope);
    this.groupId = scope.groupId;
    this.runId = scope.runId;
    this.bytes = Buffer.byteLength(JSON.stringify({ groupId: this.groupId, runId: this.runId }));
  }

  private assertSameScope(scope: WikiDiscoveryScope): void {
    assertScope(scope);
    if (scope.groupId !== this.groupId || scope.runId !== this.runId) {
      throw new FoundationError('WIKI_DISCOVERY_SCOPE_MISMATCH');
    }
  }

  /** Validates the entire decoded listing before committing any path; no parsing, normalization or I/O. */
  ingestDecodedPaths(listing: DecodedWikiPathListing): void {
    this.assertSameScope(listing);
    if (
      listing.sourceTool !== 'sop_list_tree' ||
      typeof listing.sourceReadAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(listing.sourceReadAt) ||
      !Number.isFinite(Date.parse(listing.sourceReadAt)) ||
      new Date(listing.sourceReadAt).toISOString() !== listing.sourceReadAt
    ) {
      throw new FoundationError('WIKI_DISCOVERY_SOURCE_INVALID');
    }
    if (
      Object.keys(listing).some(
        (key) =>
          ![
            'groupId',
            'runId',
            'sourceTool',
            'sourceReadAt',
            'listingPath',
            'canonicalPaths',
          ].includes(key),
      ) ||
      !Array.isArray(listing.canonicalPaths)
    ) {
      throw new FoundationError('WIKI_DISCOVERY_LIST_INVALID');
    }
    const metadata = Object.freeze({
      groupId: this.groupId,
      runId: this.runId,
      sourceTool: listing.sourceTool,
      sourceReadAt: listing.sourceReadAt,
      ...(listing.listingPath === undefined ? {} : { listingPath: listing.listingPath }),
    });
    const metadataBytes = Buffer.byteLength(JSON.stringify(metadata), 'utf8');
    if (
      metadataBytes > WIKI_DISCOVERY_LIMITS.maxMetadataBytes ||
      this.listings >= WIKI_DISCOVERY_LIMITS.maxListings ||
      listing.canonicalPaths.length > WIKI_DISCOVERY_LIMITS.maxPaths
    ) {
      throw new FoundationError('WIKI_DISCOVERY_LIMIT_EXCEEDED');
    }
    if (listing.listingPath !== undefined) assertCanonicalPath(listing.listingPath);
    const seen = new Set<string>();
    let addedPaths = 0;
    // Accounting includes per-listing/per-path overhead, not just raw UTF-8 text.
    let addedBytes = metadataBytes + 64;
    for (const path of listing.canonicalPaths) {
      if (typeof path !== 'string') throw new FoundationError('WIKI_DISCOVERY_PATH_INVALID');
      if (!this.paths.has(path)) {
        addedPaths++;
        addedBytes += Buffer.byteLength(path, 'utf8') + 64;
      }
      if (
        this.paths.size + addedPaths > WIKI_DISCOVERY_LIMITS.maxPaths ||
        this.bytes + addedBytes > WIKI_DISCOVERY_LIMITS.maxBytes
      ) {
        throw new FoundationError('WIKI_DISCOVERY_LIMIT_EXCEEDED');
      }
      assertCanonicalPath(path);
      if (seen.has(path)) throw new FoundationError('WIKI_DISCOVERY_DUPLICATE_PATH');
      if (
        listing.listingPath !== undefined &&
        path !== listing.listingPath &&
        !path.startsWith(`${listing.listingPath}/`)
      ) {
        throw new FoundationError('WIKI_DISCOVERY_PREFIX_MISMATCH');
      }
      seen.add(path);
    }
    if (this.bytes + addedBytes > WIKI_DISCOVERY_LIMITS.maxBytes) {
      throw new FoundationError('WIKI_DISCOVERY_LIMIT_EXCEEDED');
    }
    for (const path of seen) {
      if (!this.paths.has(path)) this.paths.set(path, metadata);
    }
    this.bytes += addedBytes;
    this.listings++;
  }

  /** An exact discovered path proves navigation provenance, not authorization or file existence. */
  assertDiscoveredRead(read: WikiReadPath): WikiPathDiscoveryEvidence {
    this.assertSameScope(read);
    assertCanonicalPath(read.path);
    const evidence = this.paths.get(read.path);
    if (!evidence) throw new FoundationError('WIKI_PATH_NOT_DISCOVERED');
    return Object.freeze({ ...evidence, path: read.path });
  }
}
