import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import type { LeafNativeNamespacePrincipal } from './namespace';
import {
  createLeafNativeNamespaceAuthority,
  NativeNamespaceAuthorityError,
  readLeafNativeNamespaceAuthorityFile,
} from './namespace';
import { configSchema } from '../../../../data-provider/src/config';

// Windows test host has no O_NOFOLLOW. The real Linux reader's flag is asserted at this OS boundary.
jest.mock('node:fs', () => {
  const actual = jest.requireActual('node:fs');
  return { ...actual, constants: { ...actual.constants, O_NOFOLLOW: 131072 } };
});
const path = '/app/data/.native-namespace/authority-v1.json';
const businessTenantId = 'synthetic-business';
const principal: LeafNativeNamespacePrincipal = {
  nativeUserId: 'a'.repeat(24),
  provider: 'leaf',
  idOnTheSource: ' original-subject ',
  tenantId: businessTenantId,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const digest = () =>
  hash(
    Buffer.from(
      JSON.stringify([principal.nativeUserId, principal.provider, principal.idOnTheSource]),
    ),
  );
function document() {
  return {
    version: 1,
    kind: 'leaf-native-namespace-authority',
    businessTenantId,
    entries: [
      {
        nativeUserId: principal.nativeUserId,
        expectedIdentityTenantId: businessTenantId,
        bindingDigest: digest(),
        originalUserCreatedAt: '2026-01-01T00:00:00.000Z',
        dataScope: { kind: 'absent' },
        sourceProofPins: { receiptSha256: 'b'.repeat(64), sourceUserProofSha256: 'c'.repeat(64) },
      },
    ],
  };
}
function setup(value: object = document(), text = JSON.stringify(value)) {
  const bytes = Buffer.from(text);
  const readAuthority = jest.fn(async () => bytes);
  const loadConfig = jest.fn(async () => ({
    config: { leafNativeNamespaces: { authorityFile: path, authoritySha256: hash(bytes) } },
  }));
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId,
    readAuthority,
    loadConfig,
  });
  return { authority, bytes, readAuthority, loadConfig };
}
const expectInvalid = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toMatchObject({
    code: 'NATIVE_NAMESPACE_AUTHORITY_INVALID',
    message: 'NATIVE_NAMESPACE_AUTHORITY_INVALID',
  });
};

test('operator-pinned exact binding authorizes absent data namespace without changing the loaded principal', async () => {
  const { authority, readAuthority } = setup();
  const original = { ...principal };
  expect(await authority.resolve(principal)).toEqual({ kind: 'absent' });
  expect(principal).toEqual(original);
  expect(readAuthority).toHaveBeenCalledWith(path);
  const scope = await authority.resolve({
    ...principal,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  expect(Object.isFrozen(scope)).toBe(true);
  expect(readAuthority).toHaveBeenCalledTimes(1);
});

test.each([
  { provider: 'google' },
  { provider: undefined },
  { provider: null },
  { idOnTheSource: 'original-subject' },
  { idOnTheSource: undefined },
  { idOnTheSource: null },
  { tenantId: 'foreign' },
  { tenantId: undefined },
  { tenantId: null },
  { tenantId: '' },
  { createdAt: undefined },
  { createdAt: '2026-01-02T00:00:00.000Z' },
])(
  'matching ID rejects changed or missing binding %j instead of a namespace fallback',
  async (change) => {
    const { authority } = setup();
    await expectInvalid(authority.resolve({ ...principal, ...change }));
  },
);

test('a matching recovery ID missing the current identity tenant cannot take the current-document absence path', async () => {
  const { authority } = setup();
  const { tenantId: _tenant, ...absent } = principal;
  await expectInvalid(authority.resolve(absent));
});

test('unlisted named and ordinary nonLeaf principals have no override and need no invented source identity', async () => {
  const { authority } = setup();
  expect(
    await authority.resolve({ nativeUserId: 'd'.repeat(24), tenantId: businessTenantId }),
  ).toBeUndefined();
  expect(await authority.resolve({ nativeUserId: 'd'.repeat(24) })).toBeUndefined();
  expect(
    await authority.resolve({ ...principal, nativeUserId: 'd'.repeat(24), createdAt: undefined }),
  ).toBeUndefined();
});

test('a verified current Leaf document genuinely lacking the tenant property needs no historical proof/config', async () => {
  const readAuthority = jest.fn(async () => Buffer.alloc(0));
  const authority = createLeafNativeNamespaceAuthority({
    loadConfig: async () => ({}),
    readAuthority,
  });
  const { tenantId: _tenant, ...absent } = principal;
  expect(await authority.resolve(absent)).toEqual({ kind: 'absent' });
  expect(readAuthority).not.toHaveBeenCalled();
});

test.each([
  { provider: undefined },
  { provider: null },
  { idOnTheSource: undefined },
  { idOnTheSource: '' },
  { idOnTheSource: ' ' },
  { createdAt: undefined },
  { createdAt: 'bad' },
  { nativeUserId: 'not-a-native-id' },
])('current Leaf absence requires actual verified identity fields %j', async (change) => {
  const { tenantId: _tenant, ...absent } = principal;
  const authority = createLeafNativeNamespaceAuthority({
    loadConfig: async () => ({}),
    readAuthority: async () => Buffer.alloc(0),
  });
  if (
    (change.provider === undefined && Object.prototype.hasOwnProperty.call(change, 'provider')) ||
    change.provider === null
  ) {
    expect(await authority.resolve({ ...absent, ...change })).toBeUndefined();
  } else await expectInvalid(authority.resolve({ ...absent, ...change }));
});

test.each([undefined, null, ''])(
  'explicit tenant %s is never treated as a missing property',
  async (tenantId) => {
    const { tenantId: _tenant, ...absent } = principal;
    const authority = createLeafNativeNamespaceAuthority({
      loadConfig: async () => ({}),
      readAuthority: async () => Buffer.alloc(0),
    });
    await expectInvalid(authority.resolve({ ...absent, tenantId }));
  },
);

test.each([
  '/app/data/.native-namespace/../authority.json',
  '/app/data/.native-namespace/a/b.json',
  '/app/data/.native-namespace/./authority.json',
  '/app/data/.native-namespace/authority.JSON',
  '/app/data/.native-namespace\\authority.json',
  '/uploads/authority.json',
  '/app/data/.native-namespace/%2e%2e.json',
  '/app/data/.native-namespace/../x.json',
])('rejects unsafe authority path %s before reading', async (authorityFile) => {
  const { bytes, readAuthority } = setup();
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId,
    readAuthority,
    loadConfig: async () => ({
      config: { leafNativeNamespaces: { authorityFile, authoritySha256: hash(bytes) } },
    }),
  });
  await expectInvalid(authority.resolve(principal));
  expect(readAuthority).not.toHaveBeenCalled();
});

test.each(['/app/native-namespace/authority.json', path])(
  'accepts the two explicit canonical roots: %s',
  async (authorityFile) => {
    const { bytes, readAuthority } = setup();
    const authority = createLeafNativeNamespaceAuthority({
      businessTenantId,
      readAuthority,
      loadConfig: async () => ({
        config: { leafNativeNamespaces: { authorityFile, authoritySha256: hash(bytes) } },
      }),
    });
    expect(await authority.resolve(principal)).toEqual({ kind: 'absent' });
  },
);

test('whole-byte pin rejects drift and invalid UTF8, BOM, duplicate keys, whitespace, and oversize input', async () => {
  const valid = document();
  for (const text of [
    '{bad',
    '\uFEFF' + JSON.stringify(valid),
    JSON.stringify(valid) + '\n',
    JSON.stringify(valid).replace('"version":1', '"version":0,"version":1'),
  ]) {
    await expectInvalid(setup(valid, text).authority.resolve(principal));
  }
  for (const bytes of [Buffer.from([0xff]), Buffer.alloc(1024 * 1024 + 1, 32)]) {
    const authority = createLeafNativeNamespaceAuthority({
      businessTenantId,
      readAuthority: async () => bytes,
      loadConfig: async () => ({
        config: { leafNativeNamespaces: { authorityFile: path, authoritySha256: hash(bytes) } },
      }),
    });
    await expectInvalid(authority.resolve(principal));
  }
  const state = setup();
  state.readAuthority.mockResolvedValue(
    Buffer.from(JSON.stringify({ ...valid, businessTenantId: 'changed' })),
  );
  await expectInvalid(state.authority.resolve(principal));
});

test('strict manifest schema rejects missing/foreign proof, duplicate IDs, wrong scope and excessive entries', async () => {
  const valid = document();
  const first = valid.entries[0];
  for (const value of [
    { ...valid, version: 2 },
    { ...valid, kind: 'other' },
    { ...valid, businessTenantId: 'foreign' },
    { ...valid, unexpected: true },
    { ...valid, entries: [first, first] },
    { ...valid, entries: Array.from({ length: 1001 }, () => first) },
    { ...valid, entries: [{ ...first, nativeUserId: 'bad' }] },
    { ...valid, entries: [{ ...first, dataScope: { kind: 'tenant', tenantId: 'other' } }] },
    { ...valid, entries: [{ ...first, sourceProofPins: { receiptSha256: 'b'.repeat(64) } }] },
    {
      ...valid,
      entries: [
        {
          ...first,
          sourceProofPins: { receiptSha256: 'bad', sourceUserProofSha256: 'c'.repeat(64) },
        },
      ],
    },
    { ...valid, entries: [{ ...first, originalUserCreatedAt: '2026-01-01T00:00:00Z' }] },
  ])
    await expectInvalid(setup(value).authority.resolve(principal));
});

test('configured business scope and config shape fail closed even for an unlisted named principal', async () => {
  const state = setup();
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId: 'foreign',
    loadConfig: state.loadConfig,
    readAuthority: state.readAuthority,
  });
  await expectInvalid(authority.resolve({ ...principal, nativeUserId: 'd'.repeat(24) }));
  for (const bad of [
    null,
    {},
    { authorityFile: path, authoritySha256: 'bad' },
    { authorityFile: path, authoritySha256: hash(state.bytes), extra: true },
  ]) {
    const invalid = createLeafNativeNamespaceAuthority({
      businessTenantId,
      readAuthority: state.readAuthority,
      loadConfig: async () => ({ config: { leafNativeNamespaces: bad } }) as never,
    });
    await expectInvalid(invalid.resolve(principal));
  }
});

test('singleflight is keyed by file plus pin, and failed reads clear the promise without a last-good fallback', async () => {
  const state = setup();
  let release!: (bytes: typeof state.bytes) => void;
  state.readAuthority.mockImplementation(
    () =>
      new Promise<typeof state.bytes>((resolve) => {
        release = resolve;
      }),
  );
  const calls = [state.authority.resolve(principal), state.authority.resolve(principal)];
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  release(state.bytes);
  expect(await Promise.all(calls)).toEqual([{ kind: 'absent' }, { kind: 'absent' }]);
  expect(state.readAuthority).toHaveBeenCalledTimes(1);
  const retry = setup();
  retry.readAuthority.mockImplementationOnce(() => {
    throw new Error('private path, subject, proof');
  });
  await expect(retry.authority.resolve(principal)).rejects.toMatchObject({
    code: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE',
    message: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE',
  });
  expect(await retry.authority.resolve(principal)).toEqual({ kind: 'absent' });
  expect(retry.readAuthority).toHaveBeenCalledTimes(2);
});

test('config failures never leak their raw diagnostic or become absence', async () => {
  const authority = createLeafNativeNamespaceAuthority({
    loadConfig: async () => {
      throw new Error('secret operator path');
    },
    readAuthority: async () => Buffer.alloc(0),
  });
  await expect(authority.resolve(principal)).rejects.toEqual(
    new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE'),
  );
});

test('shared config field is opt-in, strict, and supports the existing data bind private subdirectory', () => {
  const schema = configSchema.pick({ leafNativeNamespaces: true });
  expect(schema.parse({})).toEqual({});
  expect(
    schema.parse({
      leafNativeNamespaces: { authorityFile: path, authoritySha256: 'a'.repeat(64) },
    }),
  ).toEqual({ leafNativeNamespaces: { authorityFile: path, authoritySha256: 'a'.repeat(64) } });
  expect(
    schema.safeParse({
      leafNativeNamespaces: {
        authorityFile: '/uploads/proof.json',
        authoritySha256: 'a'.repeat(64),
      },
    }).success,
  ).toBe(false);
  expect(
    schema.safeParse({
      leafNativeNamespaces: { authorityFile: path, authoritySha256: 'a'.repeat(64), extra: true },
    }).success,
  ).toBe(false);
});

async function fileFixture(bytes = Buffer.from('actual bounded filesystem bytes')) {
  const root = await fs.mkdtemp(join(tmpdir(), 'native-authority-reader-'));
  const file = join(root, 'authority.json');
  await fs.writeFile(file, bytes);
  const directory = await fs.lstat(root, { bigint: true });
  const leaf = await fs.lstat(file, { bigint: true });
  const handle = await fs.open(file, 'r');
  const stat = jest
    .spyOn(fs, 'lstat')
    .mockImplementation(async (value) => (String(value) === path ? leaf : directory));
  jest.spyOn(fs, 'realpath').mockImplementation(async (value) => String(value));
  const open = jest.spyOn(fs, 'open').mockImplementation(async (value, flags) => {
    expect(value).toBe(path);
    expect(flags).toBe(constants.O_RDONLY | constants.O_NOFOLLOW);
    return handle;
  });
  return {
    handle,
    stat,
    leaf,
    directory,
    open,
    cleanup: async () => {
      jest.restoreAllMocks();
      if (handle.fd !== -1) await handle.close();
      await fs.unlink(file);
      await fs.rmdir(root);
    },
  };
}

test('secure reader uses actual bounded filehandle bytes with canonical metadata and closes the descriptor', async () => {
  const fixture = await fileFixture();
  try {
    expect(Buffer.from(await readLeafNativeNamespaceAuthorityFile(path)).toString()).toBe(
      'actual bounded filesystem bytes',
    );
    expect(fixture.handle.fd).toBe(-1);
  } finally {
    await fixture.cleanup();
  }
});

test.each(['directory', 'leaf', 'alias', 'size', 'inode', 'operation'] as const)(
  'secure reader rejects %s without returning unsafe bytes or diagnostics',
  async (kind) => {
    const fixture = await fileFixture();
    try {
      if (kind === 'directory')
        jest.spyOn(fixture.directory, 'isSymbolicLink').mockReturnValue(true);
      if (kind === 'leaf') jest.spyOn(fixture.leaf, 'isSymbolicLink').mockReturnValue(true);
      if (kind === 'alias') jest.mocked(fs.realpath).mockResolvedValue('/outside/operator.json');
      if (kind === 'size') fixture.leaf.size = BigInt(1024 * 1024 + 1);
      if (kind === 'inode') {
        const changed = { ...fixture.leaf };
        fixture.leaf.ino += 1n;
        jest
          .spyOn(fixture.handle, 'stat')
          .mockResolvedValue(Object.assign(await fixture.handle.stat({ bigint: true }), changed));
      }
      if (kind === 'operation') fixture.stat.mockRejectedValue(new Error('secret filesystem path'));
      const result = readLeafNativeNamespaceAuthorityFile(path);
      if (kind === 'operation')
        await expect(result).rejects.toMatchObject({
          code: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE',
          message: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE',
        });
      else await expectInvalid(result);
    } finally {
      await fixture.cleanup();
    }
  },
);

test('changing the file or whole-byte pin reloads authority; a bad replacement never reuses the prior grant', async () => {
  let bytes = Buffer.from(JSON.stringify(document()));
  let authorityFile = path;
  let authoritySha256 = hash(bytes);
  const readAuthority = jest.fn(async () => bytes);
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId,
    readAuthority,
    loadConfig: async () => ({
      config: { leafNativeNamespaces: { authorityFile, authoritySha256 } },
    }),
  });
  expect(await authority.resolve(principal)).toEqual({ kind: 'absent' });
  bytes = Buffer.from(JSON.stringify({ ...document(), entries: [] }));
  authoritySha256 = hash(bytes);
  expect(await authority.resolve(principal)).toBeUndefined();
  authorityFile = '/app/native-namespace/new-authority.json';
  expect(await authority.resolve(principal)).toBeUndefined();
  expect(readAuthority).toHaveBeenCalledTimes(3);
  authoritySha256 = 'd'.repeat(64);
  await expectInvalid(authority.resolve(principal));
  expect(readAuthority).toHaveBeenCalledTimes(4);
});

test.each([undefined, null, { config: null }])(
  'invalid loaded config has a coded denial instead of a raw type error (%s)',
  async (value) => {
    const authority = createLeafNativeNamespaceAuthority({
      loadConfig: async () => value as never,
      readAuthority: async () => Buffer.alloc(0),
    });
    await expectInvalid(authority.resolve(principal));
  },
);

test('Windows readonly-bind style permission bits do not replace the whole-file authority pin', async () => {
  const fixture = await fileFixture();
  fixture.directory.mode = 0o40777n;
  fixture.leaf.mode = 0o100777n;
  try {
    expect(Buffer.from(await readLeafNativeNamespaceAuthorityFile(path)).toString()).toBe(
      'actual bounded filesystem bytes',
    );
  } finally {
    await fixture.cleanup();
  }
});

test('an alias change after opening the descriptor is still rejected and the descriptor closes', async () => {
  const fixture = await fileFixture();
  let leafCalls = 0;
  jest
    .mocked(fs.realpath)
    .mockImplementation(async (value) =>
      String(value) === path && ++leafCalls === 2 ? '/outside/operator.json' : String(value),
    );
  try {
    await expectInvalid(readLeafNativeNamespaceAuthorityFile(path));
    expect(fixture.handle.fd).toBe(-1);
  } finally {
    await fixture.cleanup();
  }
});

test('oversized entry arrays and deeply nested unknown fields reject before recursive serialization', async () => {
  const valid = document();
  await expectInvalid(
    setup({ ...valid, entries: Array.from({ length: 100001 }, () => null) }).authority.resolve(
      principal,
    ),
  );
  const nested = '['.repeat(20000) + 'null' + ']'.repeat(20000);
  const text = JSON.stringify(valid).slice(0, -1) + ',"extra":' + nested + '}';
  await expectInvalid(setup(valid, text).authority.resolve(principal));
});

test('a no-follow symlink race remains an invalid-authority denial without leaking the OS exception', async () => {
  const fixture = await fileFixture();
  fixture.open.mockRejectedValue(Object.assign(new Error('secret path'), { code: 'ELOOP' }));
  try {
    await expectInvalid(readLeafNativeNamespaceAuthorityFile(path));
  } finally {
    await fixture.cleanup();
  }
});

test('mutable Date and subject changes during config IO cannot turn an initially mismatched binding into a grant', async () => {
  for (const field of ['createdAt', 'subject'] as const) {
    const bytes = Buffer.from(JSON.stringify(document()));
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mutable = {
      ...principal,
      createdAt: new Date(
        field === 'createdAt' ? '2026-02-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z',
      ),
      idOnTheSource: field === 'subject' ? 'wrong original subject' : principal.idOnTheSource,
    };
    const authority = createLeafNativeNamespaceAuthority({
      businessTenantId,
      readAuthority: async () => bytes,
      loadConfig: async () => {
        await wait;
        return {
          config: { leafNativeNamespaces: { authorityFile: path, authoritySha256: hash(bytes) } },
        };
      },
    });
    const attempt = authority.resolve(mutable);
    mutable.createdAt.setTime(new Date('2026-01-01T00:00:00.000Z').getTime());
    mutable.idOnTheSource = principal.idOnTheSource;
    release();
    await expectInvalid(attempt);
  }
});

test('the authority resolves a private original snapshot while the caller retains its mutable loaded document', async () => {
  const bytes = Buffer.from(JSON.stringify(document()));
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mutable = { ...principal, createdAt: new Date('2026-01-01T00:00:00.000Z') };
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId,
    readAuthority: async () => bytes,
    loadConfig: async () => {
      await wait;
      return {
        config: { leafNativeNamespaces: { authorityFile: path, authoritySha256: hash(bytes) } },
      };
    },
  });
  const attempt = authority.resolve(mutable);
  mutable.createdAt.setTime(new Date('2026-02-01T00:00:00.000Z').getTime());
  mutable.idOnTheSource = 'changed after verification';
  release();
  expect(await attempt).toEqual({ kind: 'absent' });
  expect(mutable.createdAt.toISOString()).toBe('2026-02-01T00:00:00.000Z');
  expect(mutable.idOnTheSource).toBe('changed after verification');
});
