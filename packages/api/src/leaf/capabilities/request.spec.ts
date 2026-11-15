import { installRequestCapabilityScope, requireRequestCapabilityScope } from './request';

describe('request capability scope', () => {
  it('installs one shared resolver map and fails closed if its references are replaced', () => {
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, () => undefined);

    expect(scope.resolvers).toBe(locals.leafCapabilityResolvers);
    expect(scope.hub).toBe(locals.leafCapabilityHubPort);
    expect(requireRequestCapabilityScope(locals)).toBe(scope);
    expect(() => installRequestCapabilityScope(locals, () => undefined)).toThrow(
      'CAPABILITY_HUB_ALREADY_INSTALLED',
    );

    locals.leafCapabilityResolvers = new Map();
    expect(() => requireRequestCapabilityScope(locals)).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
  });

  it('rejects outbound use if its resolver is replaced while authorization is pending', async () => {
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, () => undefined);
    let finishAuthorization!: () => void;
    const pendingAuthorization = new Promise<void>((resolve) => {
      finishAuthorization = resolve;
    });
    const resolver = jest.fn(async () => {
      await pendingAuthorization;
      return { id: 'rc.email.message.send', revision: 1, source: 'test' };
    });
    scope.resolvers.set('rc.email.message.send', resolver);

    const authorization = scope.outbound('rc.email.message.send')('764');
    scope.resolvers.set('rc.email.message.send', async () => ({
      id: 'rc.email.message.send',
      revision: 1,
      source: 'replacement',
    }));
    finishAuthorization();

    await expect(authorization).rejects.toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
  });

  it('passes server-owned authorization context through the outbound resolver', async () => {
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, () => undefined);
    const context = {
      authorize: async () => ({
        tenantId: 'tenant',
        riverUserId: 'user',
        leafUserId: 'leaf-user',
        sessionId: 'session',
      }),
    };
    const resolver = jest.fn(async (_groupId, resolution) => {
      expect(resolution).toBe(context);
      return { id: 'rc.email.message.send', revision: 1, source: 'test' };
    });
    scope.resolvers.set('rc.email.message.send', resolver);

    await expect(scope.outbound('rc.email.message.send')('764', context)).resolves.toBeUndefined();
    expect(resolver).toHaveBeenCalledWith('764', context);
  });
});
