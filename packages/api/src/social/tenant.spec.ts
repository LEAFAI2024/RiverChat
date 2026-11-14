import type { NextFunction, Request, Response } from 'express';
import { createSocialTenantContextGuard, getConfiguredSocialTenantId } from './tenant';

describe('configured Social tenant', () => {
  it('uses the explicit platform tenant rather than the signed-in business tenant', () => {
    expect(
      getConfiguredSocialTenantId({
        SOCIAL_TENANT_ID: 'social-platform',
        LEAF_TENANT_ID: 'business',
      }),
    ).toBe('social-platform');
    expect(
      getConfiguredSocialTenantId({ SOCIAL_TENANT_ID: '', LEAF_TENANT_ID: 'legacy-platform' }),
    ).toBe('legacy-platform');
  });

  it('rejects malformed and system tenant configuration', () => {
    expect(getConfiguredSocialTenantId({ SOCIAL_TENANT_ID: ' social-platform' })).toBeUndefined();
    expect(getConfiguredSocialTenantId({ SOCIAL_TENANT_ID: '__SYSTEM__' })).toBeUndefined();
  });
});

describe('Social identity context guard', () => {
  function checkGuard(options: {
    userTenantId?: unknown;
    contextTenantId?: string;
    userId?: string;
    contextUserId?: string;
  }) {
    const req = {
      user: {
        id: options.userId ?? 'user-a',
        tenantId: options.userTenantId,
      },
    } as unknown as Request;
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;
    const next = jest.fn() as jest.MockedFunction<NextFunction>;
    createSocialTenantContextGuard({
      getTenantId: () => options.contextTenantId,
      getUserId: () => options.contextUserId ?? 'user-a',
    })(req, res, next);
    return { res, next };
  }

  it('allows requests only when authenticated and async principal scopes match', () => {
    const { res, next } = checkGuard({
      userTenantId: 'tenant-a',
      contextTenantId: 'tenant-a',
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('allows an authenticated account with no tenant in either identity context', () => {
    const { res, next } = checkGuard({});
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rejects partially missing, invalid, system, and mismatched tenant or principal scopes', () => {
    const invalidScopes: Array<[string, unknown, string | undefined, string?, string?]> = [
      ['missing authenticated tenant', undefined, 'tenant-a'],
      ['missing context tenant', 'tenant-a', undefined],
      ['system authenticated tenant', '__SYSTEM__', '__SYSTEM__'],
      ['system context tenant', 'tenant-a', '__SYSTEM__'],
      ['mismatched tenant', 'tenant-a', 'tenant-b'],
      ['malformed authenticated tenant', ' tenant-a', 'tenant-a'],
      ['mismatched authenticated principal', 'tenant-a', 'tenant-a', 'user-a', 'user-b'],
    ];
    for (const [, userTenantId, contextTenantId, userId, contextUserId] of invalidScopes) {
      const { res, next } = checkGuard({ userTenantId, contextTenantId, userId, contextUserId });
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ code: 'SOCIAL_IDENTITY_CONTEXT_REQUIRED' });
      expect(next).not.toHaveBeenCalled();
    }
  });
});
