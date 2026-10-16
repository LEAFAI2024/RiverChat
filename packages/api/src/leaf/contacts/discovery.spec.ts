import type { DecodedWikiPathListing } from './discovery';
import { WIKI_DISCOVERY_LIMITS, WikiPathDiscoveryLedger } from './discovery';

const scope = { groupId: '764', runId: 'contacts-run-1' };
const sourceReadAt = '2026-10-07T02:00:00.000Z';
const canonicalPaths = ['Contacts/林先生.yaml', 'Contacts/Jane Doe.YAML'];

function listing(change: Partial<DecodedWikiPathListing> = {}): DecodedWikiPathListing {
  return { ...scope, sourceTool: 'sop_list_tree', sourceReadAt, canonicalPaths, ...change };
}

describe('WikiPathDiscoveryLedger (synthetic decoded-list fixtures, no server payload assumptions)', () => {
  test('retains exact source evidence without deriving contact identities or permissions', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    ledger.ingestDecodedPaths(listing({ listingPath: 'Contacts' }));
    const evidence = ledger.assertDiscoveredRead({ ...scope, path: canonicalPaths[0] });
    expect(evidence).toEqual({
      ...scope,
      sourceTool: 'sop_list_tree',
      sourceReadAt,
      listingPath: 'Contacts',
      path: canonicalPaths[0],
    });
    expect(Object.isFrozen(evidence)).toBe(true);
  });

  test.each(['', '0', '-1', '01', '1.0', '1e3', ' 764', '764 ', '9007199254740992'])(
    'rejects noncanonical or unsafe group id %j',
    (groupId) => {
      expect(() => new WikiPathDiscoveryLedger({ ...scope, groupId })).toThrow(
        'WIKI_DISCOVERY_SCOPE_INVALID',
      );
    },
  );

  test('does not coerce numeric group ids', () => {
    // @ts-expect-error Runtime callers cannot bypass the string-only contract.
    expect(() => new WikiPathDiscoveryLedger({ ...scope, groupId: 764 })).toThrow(
      'WIKI_DISCOVERY_SCOPE_INVALID',
    );
  });

  test.each(['', ' run', 'run ', '\0', 'r'.repeat(257), '林'.repeat(86)])(
    'rejects invalid or oversized run id %j',
    (runId) => {
      expect(() => new WikiPathDiscoveryLedger({ ...scope, runId })).toThrow(
        'WIKI_DISCOVERY_SCOPE_INVALID',
      );
    },
  );

  test.each([{ groupId: '765' }, { runId: 'contacts-run-2' }])(
    'rejects ingestion and reads in a different scope %j',
    (change) => {
      const ledger = new WikiPathDiscoveryLedger(scope);
      ledger.ingestDecodedPaths(listing());
      expect(() => ledger.ingestDecodedPaths(listing(change))).toThrow(
        'WIKI_DISCOVERY_SCOPE_MISMATCH',
      );
      expect(() =>
        ledger.assertDiscoveredRead({ ...scope, ...change, path: canonicalPaths[0] }),
      ).toThrow('WIKI_DISCOVERY_SCOPE_MISMATCH');
    },
  );

  test('each ledger starts empty even when group and run strings match', () => {
    const first = new WikiPathDiscoveryLedger(scope);
    first.ingestDecodedPaths(listing());
    const second = new WikiPathDiscoveryLedger(scope);
    expect(() => second.assertDiscoveredRead({ ...scope, path: canonicalPaths[0] })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test.each([
    '',
    'Contacts/',
    '/Contacts/a.yaml',
    '../a.yaml',
    'Contacts/../a.yaml',
    'Contacts/./a.yaml',
    'Contacts//a.yaml',
    'Contacts/ /a.yaml',
    'Contacts\\a.yaml',
    'C:/Contacts/a.yaml',
    'https://example.test/a.yaml',
    'Contacts/a\0.yaml',
    'Contacts/a\n.yaml',
    ' Contacts/a.yaml',
    'Contacts/a.yaml ',
  ])('rejects invalid canonical path %j atomically', (path) => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() =>
      ledger.ingestDecodedPaths(listing({ canonicalPaths: ['valid.yaml', path] })),
    ).toThrow('WIKI_DISCOVERY_PATH_INVALID');
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'valid.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
    expect(() => ledger.assertDiscoveredRead({ ...scope, path })).toThrow(
      'WIKI_DISCOVERY_PATH_INVALID',
    );
  });

  test('rejects missing list, nonstring entries and raw server-result fields', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() => ledger.ingestDecodedPaths(listing({ canonicalPaths: undefined }))).toThrow(
      'WIKI_DISCOVERY_LIST_INVALID',
    );
    // @ts-expect-error Only decoded string paths are accepted.
    expect(() => ledger.ingestDecodedPaths(listing({ canonicalPaths: [123] }))).toThrow(
      'WIKI_DISCOVERY_PATH_INVALID',
    );
    const rawResult = { ...listing(), result: { isError: true } };
    expect(() => ledger.ingestDecodedPaths(rawResult)).toThrow('WIKI_DISCOVERY_LIST_INVALID');
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: canonicalPaths[0] })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test.each([
    '',
    'yesterday',
    '2026-10-07',
    '2026-10-07T02:00:00Z',
    '2026-10-07T10:00:00.000+08:00',
    '2026-02-30T02:00:00.000Z',
    '2026-10-07T25:00:00.000Z',
  ])('rejects invalid/noncanonical source read timestamp %j', (timestamp) => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() => ledger.ingestDecodedPaths(listing({ sourceReadAt: timestamp }))).toThrow(
      'WIKI_DISCOVERY_SOURCE_INVALID',
    );
  });

  test('rejects another source tool without inventing discovery', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    // @ts-expect-error Only sop_list_tree can supply this provenance.
    expect(() => ledger.ingestDecodedPaths(listing({ sourceTool: 'sop_read_file' }))).toThrow(
      'WIKI_DISCOVERY_SOURCE_INVALID',
    );
  });

  test('rejects duplicates in a listing without retaining earlier paths', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() =>
      ledger.ingestDecodedPaths(listing({ canonicalPaths: ['a.yaml', 'a.yaml'] })),
    ).toThrow('WIKI_DISCOVERY_DUPLICATE_PATH');
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'a.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test('accepts overlapping listings but preserves first exact discovery evidence', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    ledger.ingestDecodedPaths(listing({ canonicalPaths: ['a.yaml'] }));
    ledger.ingestDecodedPaths(
      listing({
        canonicalPaths: ['a.yaml', 'b.yaml'],
        sourceReadAt: '2026-10-07T02:01:00.000Z',
      }),
    );
    expect(ledger.assertDiscoveredRead({ ...scope, path: 'a.yaml' }).sourceReadAt).toBe(
      sourceReadAt,
    );
    expect(ledger.assertDiscoveredRead({ ...scope, path: 'b.yaml' }).sourceReadAt).toBe(
      '2026-10-07T02:01:00.000Z',
    );
  });

  test.each(['ContactsExtra/a.yaml', 'Contact/a.yaml', 'contacts/a.yaml'])(
    'enforces listing prefix segment and case boundaries for %s',
    (path) => {
      const ledger = new WikiPathDiscoveryLedger(scope);
      expect(() =>
        ledger.ingestDecodedPaths(listing({ listingPath: 'Contacts', canonicalPaths: [path] })),
      ).toThrow('WIKI_DISCOVERY_PREFIX_MISMATCH');
    },
  );

  test('accepts an exact prefix path but never infers its descendants or parent', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    ledger.ingestDecodedPaths(listing({ listingPath: 'Contacts', canonicalPaths: ['Contacts'] }));
    expect(ledger.assertDiscoveredRead({ ...scope, path: 'Contacts' }).path).toBe('Contacts');
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'Contacts/a.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test.each([
    'contacts/林先生.yaml',
    'Contacts/JaneDoe.YAML',
    'Contacts/Jane Doe.yaml',
    'Contacts',
  ])('never guesses or normalizes a read path %j', (path) => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    ledger.ingestDecodedPaths(listing());
    expect(() => ledger.assertDiscoveredRead({ ...scope, path })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test('validates listing prefix even for an empty result', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() =>
      ledger.ingestDecodedPaths(listing({ listingPath: '../Contacts', canonicalPaths: [] })),
    ).toThrow('WIKI_DISCOVERY_PATH_INVALID');
    ledger.ingestDecodedPaths(listing({ canonicalPaths: [] }));
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'a.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test('accepts thousands of paths with no arbitrary 100-path cap', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    const paths = Array.from({ length: 3000 }, (_, index) => `Contacts/${index}.yaml`);
    ledger.ingestDecodedPaths(listing({ canonicalPaths: paths }));
    expect(ledger.assertDiscoveredRead({ ...scope, path: paths[2999] }).path).toBe(paths[2999]);
  });

  test('enforces the path count bound before iteration', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    const paths = Array.from(
      { length: WIKI_DISCOVERY_LIMITS.maxPaths + 1 },
      (_, index) => `${index}`,
    );
    expect(() => ledger.ingestDecodedPaths(listing({ canonicalPaths: paths }))).toThrow(
      'WIKI_DISCOVERY_LIMIT_EXCEEDED',
    );
  });

  test('enforces cumulative UTF-8 bytes across listings atomically', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    const first = '林'.repeat(180000);
    const second = '陳'.repeat(180000);
    ledger.ingestDecodedPaths(listing({ canonicalPaths: [first] }));
    expect(() =>
      ledger.ingestDecodedPaths(listing({ canonicalPaths: ['new.yaml', second] })),
    ).toThrow('WIKI_DISCOVERY_LIMIT_EXCEEDED');
    expect(ledger.assertDiscoveredRead({ ...scope, path: first }).path).toBe(first);
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'new.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });

  test('rejects a single oversized path before retaining or parsing it', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    const oversized = 'x'.repeat(WIKI_DISCOVERY_LIMITS.maxBytes + 1);
    expect(() => ledger.ingestDecodedPaths(listing({ canonicalPaths: [oversized] }))).toThrow(
      'WIKI_DISCOVERY_LIMIT_EXCEEDED',
    );
    ledger.ingestDecodedPaths(listing());
    expect(ledger.assertDiscoveredRead({ ...scope, path: canonicalPaths[0] }).path).toBe(
      canonicalPaths[0],
    );
  });

  test('supports scoped User_Profile discovery with more than 100 exact file paths', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    const paths = Array.from({ length: 695 }, (_, index) => `User_Profile/user-${index + 1}.md`);
    ledger.ingestDecodedPaths(listing({ listingPath: 'User_Profile', canonicalPaths: paths }));
    expect(ledger.assertDiscoveredRead({ ...scope, path: paths[694] }).listingPath).toBe(
      'User_Profile',
    );
  });

  test('bounds metadata and repeated empty listings', () => {
    const ledger = new WikiPathDiscoveryLedger(scope);
    expect(() =>
      ledger.ingestDecodedPaths(
        listing({
          listingPath: 'p'.repeat(WIKI_DISCOVERY_LIMITS.maxMetadataBytes),
          canonicalPaths: [],
        }),
      ),
    ).toThrow('WIKI_DISCOVERY_LIMIT_EXCEEDED');
    for (let index = 0; index < WIKI_DISCOVERY_LIMITS.maxListings; index++) {
      ledger.ingestDecodedPaths(listing({ canonicalPaths: [] }));
    }
    expect(() => ledger.ingestDecodedPaths(listing())).toThrow('WIKI_DISCOVERY_LIMIT_EXCEEDED');
  });

  test('copies scope and paths so caller mutation cannot change provenance', () => {
    const callerScope = { ...scope };
    const paths = ['original.yaml'];
    const decoded = listing({ canonicalPaths: paths });
    const ledger = new WikiPathDiscoveryLedger(callerScope);
    ledger.ingestDecodedPaths(decoded);
    callerScope.groupId = '765';
    paths[0] = 'injected.yaml';
    expect(ledger.assertDiscoveredRead({ ...scope, path: 'original.yaml' }).groupId).toBe('764');
    expect(() => ledger.assertDiscoveredRead({ ...scope, path: 'injected.yaml' })).toThrow(
      'WIKI_PATH_NOT_DISCOVERED',
    );
  });
});
