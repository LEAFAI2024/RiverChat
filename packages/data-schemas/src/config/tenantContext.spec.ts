import {
  tenantStorage,
  getUserId,
  getRequestId,
  getLeafGroupIds,
  bindLeafGroupIds,
  runAsSystem,
  scopedCacheKey,
} from './tenantContext';

describe('scopedCacheKey', () => {
  it('returns base key when no ALS context is set', () => {
    expect(scopedCacheKey('MODELS_CONFIG')).toBe('MODELS_CONFIG');
  });

  it('returns base key in SYSTEM_TENANT_ID context', async () => {
    await runAsSystem(async () => {
      expect(scopedCacheKey('MODELS_CONFIG')).toBe('MODELS_CONFIG');
    });
  });

  it('appends tenantId when tenant context is active', async () => {
    await tenantStorage.run({ tenantId: 'acme' }, async () => {
      expect(scopedCacheKey('MODELS_CONFIG')).toBe('MODELS_CONFIG:acme');
    });
  });

  it('does not leak tenant context outside ALS scope', async () => {
    await tenantStorage.run({ tenantId: 'acme' }, async () => {
      expect(scopedCacheKey('KEY')).toBe('KEY:acme');
    });
    expect(scopedCacheKey('KEY')).toBe('KEY');
  });

  it('reads user and request IDs from ALS context', async () => {
    await tenantStorage.run({ userId: 'user-1', requestId: 'req-1' }, async () => {
      expect(getUserId()).toBe('user-1');
      expect(getRequestId()).toBe('req-1');
    });
  });

  it('binds only a verified Group scope to the active authenticated request', async () => {
    await tenantStorage.run({ tenantId: 'tenant-a', userId: 'user-1' }, async () => {
      bindLeafGroupIds(['764']);
      expect(getLeafGroupIds()).toEqual(['764']);
    });
    expect(getLeafGroupIds()).toBeUndefined();
  });

  it('binds verified Group scope for an authenticated user with an explicitly absent native tenant', async () => {
    await tenantStorage.run({ userId: 'user-1', nativeDataScope: { kind: 'absent' } }, async () => {
      bindLeafGroupIds(['764']);
      expect(getLeafGroupIds()).toEqual(['764']);
    });
    expect(getLeafGroupIds()).toBeUndefined();
  });

  it('rejects missing tenant context without an explicit verified native scope', async () => {
    await tenantStorage.run({ userId: 'user-1' }, async () => {
      expect(() => bindLeafGroupIds(['764'])).toThrow('LEAF_GROUP_SCOPE_REQUEST_CONTEXT_REQUIRED');
    });
  });

  it.each([
    { groupIds: [] },
    { groupIds: ['0'] },
    { groupIds: ['764', '764'] },
    { groupIds: ['not-a-group-id'] },
    { groupIds: null as unknown as readonly string[] },
  ])('rejects invalid verified Group scope $groupIds', async ({ groupIds }) => {
    await tenantStorage.run({ tenantId: 'tenant-a', userId: 'user-1' }, async () => {
      expect(() => bindLeafGroupIds(groupIds)).toThrow('LEAF_GROUP_SCOPE_INVALID');
      expect(getLeafGroupIds()).toBeUndefined();
    });
  });

  it('does not allow system or anonymous requests to bind a Group scope', async () => {
    await runAsSystem(async () => {
      expect(() => bindLeafGroupIds(['764'])).toThrow('LEAF_GROUP_SCOPE_REQUEST_CONTEXT_REQUIRED');
    });
    expect(() => bindLeafGroupIds(['764'])).toThrow('LEAF_GROUP_SCOPE_REQUEST_CONTEXT_REQUIRED');
  });

  it('preserves tenant and user identity when entering system operations but clears Group scope', async () => {
    await tenantStorage.run({ tenantId: 'tenant-a', userId: 'user-1' }, async () => {
      bindLeafGroupIds(['764']);
      await runAsSystem(async () => {
        expect(getLeafGroupIds()).toBeUndefined();
      });
      expect(getLeafGroupIds()).toEqual(['764']);
    });
  });

  it('preserves user and request context inside system tenant operations', async () => {
    await tenantStorage.run(
      { tenantId: 'acme', userId: 'user-1', requestId: 'req-1' },
      async () => {
        await runAsSystem(async () => {
          expect(getUserId()).toBe('user-1');
          expect(getRequestId()).toBe('req-1');
          expect(scopedCacheKey('KEY')).toBe('KEY');
        });
      },
    );
  });
});
