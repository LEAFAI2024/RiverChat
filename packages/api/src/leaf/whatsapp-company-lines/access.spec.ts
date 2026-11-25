import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { BrowserAccessDiagnosticDependencies } from './access';
import {
  browserAccessDiagnosticsSchema,
  browserRoleAllowsUse,
  diagnoseBrowserAccess,
} from './access';

const tenantId = 'tenant-a';
const platformUserId = 'river-user-a';
const leafUserId = 'leaf-user-a';
const groupId = 'project-a';

function createDependencies(
  overrides: Partial<BrowserAccessDiagnosticDependencies> = {},
): BrowserAccessDiagnosticDependencies {
  return {
    resolveIdentityBinding: jest.fn(async () => ({ riverUserId: platformUserId, leafUserId })),
    findUser: jest.fn(async () => ({
      id: platformUserId,
      provider: 'leaf',
      leafUserId,
      tenantId,
      role: 'USER',
    })),
    hasBrowserUse: jest.fn(async () => true),
    isProjectObserved: jest.fn(async () => true),
    isBrowserEnabled: jest.fn(async () => true),
    verifyProjectAccess: jest.fn(async () => true),
    ...overrides,
  };
}

test('returns available only when all four tenant scoped gates pass', async () => {
  const dependencies = createDependencies();

  await expect(
    diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, dependencies),
  ).resolves.toEqual({
    platformUserId,
    groupId,
    checks: {
      identityBinding: { result: 'pass' },
      browserUse: { result: 'pass' },
      projectAccessRight: { result: 'pass' },
      projectBrowserEnabled: { result: 'pass' },
    },
    overall: 'available',
  });

  expect(dependencies.resolveIdentityBinding).toHaveBeenCalledWith(tenantId, platformUserId);
  expect(dependencies.isProjectObserved).toHaveBeenCalledWith(tenantId, groupId);
  expect(dependencies.isBrowserEnabled).toHaveBeenCalledWith(tenantId, groupId);
  expect(dependencies.verifyProjectAccess).toHaveBeenCalledWith({
    tenantId,
    riverUserId: platformUserId,
    leafUserId,
    groupId,
    requireIdentity: true,
  });
});

test('distinguishes a missing or ambiguous verified identity from a lookup outage', async () => {
  const missing = createDependencies({
    resolveIdentityBinding: jest.fn(async () => null),
  });
  const missingResult = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, missing);
  expect(missingResult.checks.identityBinding).toEqual({
    result: 'fail',
    reasonCode: 'IDENTITY_MISSING',
  });
  expect(missingResult.overall).toBe('denied');
  expect(missing.verifyProjectAccess).not.toHaveBeenCalled();

  const ambiguous = createDependencies({
    resolveIdentityBinding: jest.fn(async () => {
      throw Object.assign(new Error('internal query detail'), {
        code: 'WHATSAPP_REGISTRY_IDENTITY_AMBIGUOUS',
      });
    }),
  });
  const ambiguousResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    ambiguous,
  );
  expect(ambiguousResult.checks.identityBinding).toEqual({
    result: 'fail',
    reasonCode: 'IDENTITY_AMBIGUOUS',
  });

  const unavailable = createDependencies({
    resolveIdentityBinding: jest.fn(async () => {
      throw new Error('database details');
    }),
  });
  const unavailableResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    unavailable,
  );
  expect(unavailableResult.checks.identityBinding).toEqual({
    result: 'unavailable',
    reasonCode: 'IDENTITY_UNAVAILABLE',
  });
  expect(unavailableResult.overall).toBe('indeterminate');
  expect(JSON.stringify(unavailableResult)).not.toContain('database details');
});

test('checks the target role independently but requires exact RiverChat to LEAF binding for PMS', async () => {
  const dependencies = createDependencies({
    findUser: jest.fn(async () => ({
      id: platformUserId,
      provider: 'leaf',
      leafUserId: 'different-leaf-id',
      tenantId,
      role: 'USER',
    })),
  });

  const result = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, dependencies);

  expect(result.checks.identityBinding).toEqual({
    result: 'fail',
    reasonCode: 'IDENTITY_CHANGED',
  });
  expect(result.checks.browserUse).toEqual({ result: 'pass' });
  expect(dependencies.hasBrowserUse).toHaveBeenCalledWith(tenantId, 'USER');
  expect(dependencies.verifyProjectAccess).not.toHaveBeenCalled();
});

test('does not resolve a role for a RiverChat user from another tenant', async () => {
  const dependencies = createDependencies({
    findUser: jest.fn(async () => ({
      id: platformUserId,
      provider: 'leaf',
      leafUserId,
      tenantId: 'tenant-b',
      role: 'USER',
    })),
  });

  const result = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, dependencies);

  expect(result.checks.identityBinding).toEqual({
    result: 'fail',
    reasonCode: 'IDENTITY_CHANGED',
  });
  expect(result.checks.browserUse).toEqual({
    result: 'unavailable',
    reasonCode: 'BROWSER_ROLE_UNAVAILABLE',
  });
  expect(dependencies.hasBrowserUse).not.toHaveBeenCalled();
  expect(dependencies.verifyProjectAccess).not.toHaveBeenCalled();
});

test.each([undefined, '', '   '])(
  'does not infer USER permissions when the target role is missing (%s)',
  async (role) => {
    const dependencies = createDependencies({
      findUser: jest.fn(async () => ({
        id: platformUserId,
        provider: 'leaf',
        leafUserId,
        tenantId,
        role,
      })),
    });

    const result = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, dependencies);

    expect(result.checks.browserUse).toEqual({
      result: 'unavailable',
      reasonCode: 'BROWSER_ROLE_UNAVAILABLE',
    });
    expect(dependencies.hasBrowserUse).not.toHaveBeenCalled();
  },
);

test('distinguishes denied Browser role capability from role lookup failure', async () => {
  const denied = createDependencies({ hasBrowserUse: jest.fn(async () => false) });
  const deniedResult = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, denied);
  expect(deniedResult.checks.browserUse).toEqual({
    result: 'fail',
    reasonCode: 'BROWSER_USE_DENIED',
  });
  expect(deniedResult.overall).toBe('denied');

  const unavailable = createDependencies({ hasBrowserUse: jest.fn(async () => null) });
  const unavailableResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    unavailable,
  );
  expect(unavailableResult.checks.browserUse).toEqual({
    result: 'unavailable',
    reasonCode: 'BROWSER_ROLE_UNAVAILABLE',
  });
  expect(unavailableResult.overall).toBe('indeterminate');

  const permissions = { [PermissionTypes.BROWSER]: { [Permissions.USE]: true } };
  expect(browserRoleAllowsUse({ permissions })).toBe(true);
  expect(browserRoleAllowsUse({ permissions: {} })).toBe(false);
  expect(browserRoleAllowsUse(null)).toBeNull();
});

test('distinguishes live PMS denial from AccessRight unavailability and identity races', async () => {
  const denied = createDependencies({ verifyProjectAccess: jest.fn(async () => false) });
  const deniedResult = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, denied);
  expect(deniedResult.checks.projectAccessRight).toEqual({
    result: 'fail',
    reasonCode: 'PMS_PROJECT_ACCESS_DENIED',
  });

  const unavailable = createDependencies({
    verifyProjectAccess: jest.fn(async () => {
      throw Object.assign(new Error('provider response'), { code: 'ACCESS_TRANSPORT_FAILED' });
    }),
  });
  const unavailableResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    unavailable,
  );
  expect(unavailableResult.checks.projectAccessRight).toEqual({
    result: 'unavailable',
    reasonCode: 'PMS_ACCESS_UNAVAILABLE',
  });
  expect(JSON.stringify(unavailableResult)).not.toContain('provider response');

  const databaseUnavailable = createDependencies({
    verifyProjectAccess: jest.fn(async () => {
      throw new Error('database connection details');
    }),
  });
  const databaseResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    databaseUnavailable,
  );
  expect(databaseResult.checks.projectAccessRight).toEqual({
    result: 'unavailable',
    reasonCode: 'PMS_ACCESS_UNAVAILABLE',
  });
  expect(JSON.stringify(databaseResult)).not.toContain('database connection details');

  const changed = createDependencies({
    verifyProjectAccess: jest.fn(async () => {
      throw Object.assign(new Error('identity changed'), { code: 'IDENTITY_CHANGED' });
    }),
  });
  const changedResult = await diagnoseBrowserAccess({ tenantId, platformUserId, groupId }, changed);
  expect(changedResult.checks.identityBinding).toEqual({
    result: 'unavailable',
    reasonCode: 'IDENTITY_CHANGED',
  });
  expect(changedResult.checks.projectAccessRight).toEqual({
    result: 'unavailable',
    reasonCode: 'IDENTITY_CHANGED',
  });
});

test('does not treat an unobserved Project as absent from the authoritative directory', async () => {
  const unobserved = createDependencies({ isProjectObserved: jest.fn(async () => false) });
  const unobservedResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    unobserved,
  );
  expect(unobservedResult.checks.projectBrowserEnabled).toEqual({
    result: 'unavailable',
    reasonCode: 'PROJECT_BROWSER_UNAVAILABLE',
  });
  expect(unobservedResult.checks.projectAccessRight).toEqual({
    result: 'unavailable',
    reasonCode: 'PROJECT_UNAVAILABLE',
  });
  expect(unobservedResult.overall).toBe('indeterminate');
  expect(browserAccessDiagnosticsSchema.safeParse(unobservedResult).success).toBe(true);
  expect(
    browserAccessDiagnosticsSchema.safeParse({
      ...unobservedResult,
      checks: {
        ...unobservedResult.checks,
        projectAccessRight: { result: 'fail', reasonCode: 'PROJECT_NOT_FOUND' },
      },
    }).success,
  ).toBe(false);
  expect(unobserved.verifyProjectAccess).not.toHaveBeenCalled();

  const lookupUnavailable = createDependencies({
    isProjectObserved: jest.fn(async () => {
      throw new Error('project query details');
    }),
  });
  const unavailableResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    lookupUnavailable,
  );
  expect(unavailableResult.checks.projectBrowserEnabled).toEqual({
    result: 'unavailable',
    reasonCode: 'PROJECT_BROWSER_UNAVAILABLE',
  });
  expect(unavailableResult.checks.projectAccessRight).toEqual({
    result: 'unavailable',
    reasonCode: 'PROJECT_UNAVAILABLE',
  });
  expect(unavailableResult.overall).toBe('indeterminate');
  expect(JSON.stringify(unavailableResult)).not.toContain('project query details');
});

test('distinguishes a disabled Browser switch from unavailable project settings', async () => {
  const disabled = createDependencies({ isBrowserEnabled: jest.fn(async () => false) });
  const disabledResult = await diagnoseBrowserAccess(
    { tenantId, platformUserId, groupId },
    disabled,
  );
  expect(disabledResult.checks.projectBrowserEnabled).toEqual({
    result: 'fail',
    reasonCode: 'PROJECT_BROWSER_DISABLED',
  });
});
