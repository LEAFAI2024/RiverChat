import { logger, tenantStorage } from '@librechat/data-schemas';
import type { Request, Response, NextFunction } from 'express';
import type { TenantContext } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';
import type {
  LeafNativeNamespaceAuthority,
  LeafNativeNamespacePrincipal,
} from '../../leaf/login/namespace';
import { createNativeNamespaceTenantMiddleware } from '../native';
import { createLeafNativeScopeResolver } from '../../leaf/login/scopeResolution';
import { FoundationError } from '../../leaf/foundation/types';
import { resolveNativeRequestTenantId } from '../tenant';

type ResolvedScope = Awaited<ReturnType<LeafNativeNamespaceAuthority['resolve']>>;
type Outcome = {
  passed: boolean;
  status?: number;
  body?: unknown;
  context?: TenantContext;
  nativeTenantId?: string;
};

interface ResponseFixture {
  headersSent: boolean;
  status: jest.Mock<ResponseFixture, [number]>;
  json: jest.Mock<ResponseFixture, [unknown]>;
}

function fixture(
  settings: {
    provider?: string;
    resolveOtherProvidersWithAuthority?: boolean;
    validConfig?: boolean;
  } = {},
) {
  const req = {
    headers: {},
    user: {
      id: 'a'.repeat(24),
      provider: settings.provider ?? 'leaf',
      idOnTheSource: 'verified-source-subject',
      tenantId: 'identity-tenant',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  } as unknown as ServerRequest;
  const resolveRegisteredNamespace = jest.fn(
    async (_principal: LeafNativeNamespacePrincipal): Promise<ResolvedScope> => ({
      kind: 'absent',
    }),
  );
  const loadConfig = jest.fn(async () => {
    if (settings.validConfig) return { config: {} };
    throw new Error('JSON_AUTHORITY_MUST_NOT_RUN');
  });
  const readAuthority = jest.fn(async (): Promise<Uint8Array> => {
    throw new Error('JSON_FILE_MUST_NOT_BE_READ');
  });
  const middleware = createNativeNamespaceTenantMiddleware({
    businessTenantId: 'business-tenant',
    loadConfig,
    readAuthority,
    resolveRegisteredNamespace,
    resolveOtherProvidersWithAuthority: settings.resolveOtherProvidersWithAuthority,
  });
  const run = () =>
    new Promise<Outcome>((resolve, reject) => {
      let status = 200;
      const res: ResponseFixture = {
        headersSent: false,
        status: jest.fn((value: number) => {
          status = value;
          return res;
        }),
        json: jest.fn((body: unknown) => {
          resolve({ passed: false, status, body });
          return res;
        }),
      };
      const next: NextFunction = (error?: unknown) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({
          passed: true,
          context: tenantStorage.getStore(),
          nativeTenantId: resolveNativeRequestTenantId(req),
        });
      };
      middleware(req as unknown as Request, res as unknown as Response, next);
    });
  return { req, run, resolveRegisteredNamespace, loadConfig, readAuthority };
}

beforeEach(() => {
  jest.spyOn(logger, 'warn').mockImplementation(() => logger);
});

it('denies a LEAF request when the disabled runtime rejects the DB resolver', async () => {
  const { run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture();
  resolveRegisteredNamespace.mockRejectedValue(new FoundationError('LEAF_LOGIN_DISABLED'));
  const result = await run();
  expect(result.passed).toBe(false);
  expect(result.status).toBe(503);
  expect(loadConfig).not.toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
});

it('preserves the non-LEAF authority path when LEAF login is disabled', async () => {
  const { run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture({
    provider: 'local',
    resolveOtherProvidersWithAuthority: true,
  });
  const result = await run();
  expect(result.passed).toBe(false);
  expect(result.status).toBe(503);
  expect(loadConfig).toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
  expect(resolveRegisteredNamespace).not.toHaveBeenCalled();
});

it('preserves the non-LEAF tenant context with valid authority config when LEAF is disabled', async () => {
  const { run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture({
    provider: 'local',
    resolveOtherProvidersWithAuthority: true,
    validConfig: true,
  });
  const result = await run();
  expect(result.passed).toBe(true);
  expect(result.context?.tenantId).toBe('identity-tenant');
  expect(result.nativeTenantId).toBe('identity-tenant');
  expect(loadConfig).toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
  expect(resolveRegisteredNamespace).not.toHaveBeenCalled();
});

it('preserves the non-LEAF direct context path when LEAF login is enabled', async () => {
  const { run, resolveRegisteredNamespace, loadConfig } = fixture({ provider: 'local' });
  expect((await run()).passed).toBe(true);
  expect(loadConfig).not.toHaveBeenCalled();
  expect(resolveRegisteredNamespace).not.toHaveBeenCalled();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('binds the registered absent namespace while retaining the authenticated identity tenant', async () => {
  const { req, run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture();
  const result = await run();

  expect(result.passed).toBe(true);
  expect(result.context).toMatchObject({
    tenantId: 'identity-tenant',
    userId: req.user?.id,
    nativeDataScope: { kind: 'absent' },
  });
  expect(result.nativeTenantId).toBeUndefined();
  expect(resolveRegisteredNamespace).toHaveBeenCalledWith({
    nativeUserId: req.user?.id,
    provider: 'leaf',
    idOnTheSource: 'verified-source-subject',
    tenantId: 'identity-tenant',
    createdAt: req.user?.createdAt,
  });
  expect(loadConfig).not.toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
});

it('uses the registered native tenant rather than substituting the identity tenant', async () => {
  const { run, resolveRegisteredNamespace } = fixture();
  resolveRegisteredNamespace.mockResolvedValue({
    kind: 'tenant',
    tenantId: 'native-content-tenant',
  });

  const result = await run();
  expect(result.passed).toBe(true);
  expect(result.context).toMatchObject({
    tenantId: 'identity-tenant',
    nativeDataScope: { kind: 'tenant', tenantId: 'native-content-tenant' },
  });
  expect(result.nativeTenantId).toBe('native-content-tenant');
});

it('retains a local account identity scope without consulting LEAF DB or JSON authority', async () => {
  const { req, run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture();
  if (!req.user) throw new Error('Fixture principal missing');
  req.user.provider = 'local';
  const result = await run();
  expect(result.passed).toBe(true);
  expect(result.context).toMatchObject({ tenantId: 'identity-tenant', userId: req.user.id });
  expect(result.nativeTenantId).toBe('identity-tenant');
  expect(resolveRegisteredNamespace).not.toHaveBeenCalled();
  expect(loadConfig).not.toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
});

it('rejects a missing DB registration without falling back to identity or JSON authority', async () => {
  const { run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture();
  resolveRegisteredNamespace.mockResolvedValue(undefined);

  expect(await run()).toEqual({
    passed: false,
    status: 403,
    body: { error: 'NATIVE_NAMESPACE_AUTHORITY_INVALID' },
  });
  expect(loadConfig).not.toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
});

it('returns unavailable for a DB failure without disclosing its details or using JSON fallback', async () => {
  const { run, resolveRegisteredNamespace, loadConfig, readAuthority } = fixture();
  resolveRegisteredNamespace.mockRejectedValue(new Error('private-database-location-and-query'));

  expect(await run()).toEqual({
    passed: false,
    status: 503,
    body: { error: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE' },
  });
  expect(logger.warn).toHaveBeenCalledWith(
    '[native-namespace] Could not establish authenticated content scope',
    { code: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE' },
  );
  expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).not.toContain(
    'private-database-location-and-query',
  );
  expect(loadConfig).not.toHaveBeenCalled();
  expect(readAuthority).not.toHaveBeenCalled();
});

it.each(['NATIVE_SCOPE_IDENTITY_MISMATCH', 'NATIVE_SCOPE_UNREGISTERED', 'NATIVE_SCOPE_CONFLICT'])(
  'rejects a DB authority denial (%s) without exposing internal details',
  async (code) => {
    const { run, resolveRegisteredNamespace } = fixture();
    resolveRegisteredNamespace.mockRejectedValue(new FoundationError(code));
    expect(await run()).toEqual({
      passed: false,
      status: 403,
      body: { error: 'NATIVE_NAMESPACE_AUTHORITY_INVALID' },
    });
  },
);

it('rejects an authenticated principal changed while its DB registration is being resolved', async () => {
  const { req, run, resolveRegisteredNamespace } = fixture();
  resolveRegisteredNamespace.mockImplementation(async () => {
    if (!req.user) throw new Error('Fixture principal missing');
    req.user.idOnTheSource = 'changed-source-subject';
    return { kind: 'absent' };
  });

  expect(await run()).toEqual({
    passed: false,
    status: 403,
    body: { error: 'NATIVE_NAMESPACE_AUTHORITY_INVALID' },
  });
});

it.each(['registered', 'unregistered', 'pending-identity', 'failure'] as const)(
  'applies the DB-only resolver to authenticated middleware (%s)',
  async (state) => {
    const { run, resolveRegisteredNamespace } = fixture();
    const resolver = createLeafNativeScopeResolver({
      lookup: async () => {
        if (state === 'failure') throw new Error('DB_UNAVAILABLE');
        if (state === 'registered') return { state, scope: { kind: 'absent' } };
        return { state };
      },
    });
    resolveRegisteredNamespace.mockImplementation(resolver.resolve);
    const outcome = await run();
    if (state === 'registered') {
      expect(outcome.passed).toBe(true);
      expect(outcome.context?.nativeDataScope).toEqual({ kind: 'absent' });
    } else {
      expect(outcome.passed).toBe(false);
      expect(outcome.status).toBe(state === 'failure' ? 503 : 403);
    }
  },
);
