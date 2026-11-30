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

  it('discovers and invokes only registered handlers with the current Group and revision', async () => {
    const validateGroup = jest.fn();
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, validateGroup);
    const authorization = {
      authorize: async () => ({
        tenantId: 'tenant',
        riverUserId: 'user',
        leafUserId: 'leaf-user',
        sessionId: 'session',
      }),
    };
    const parse = jest.fn((value: unknown) => {
      if (value == null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      const input = value as Record<string, unknown>;
      if (typeof input.recordId !== 'string' || Object.keys(input).length !== 1) throw new Error();
      return { recordId: input.recordId };
    });
    const resolve = jest.fn(
      async ({
        groupId,
        authorization: resolution,
      }: {
        groupId: string;
        authorization?: unknown;
      }) => {
        expect(groupId).toBe('764');
        expect(resolution).toBe(authorization);
        return {
          description: 'Read one authorized record',
          tool: 'leaf_capability_invoke',
        };
      },
    );
    const handler = jest.fn(async (context: { groupId: string }, input: unknown) => ({
      groupId: context.groupId,
      input,
    }));
    const registration = {
      id: 'rc.example.record.read',
      revision: 3,
      source: 'example',
      authorization: { feature: 'LEAF_EXAMPLE', permissions: ['READ'] },
      schema: { jsonSchema: { type: 'object' }, parse },
      resolve,
      invoke: handler,
    };
    scope.register(registration);

    await expect(scope.hub('764', registration.id, authorization)).resolves.toMatchObject({
      id: registration.id,
      revision: 3,
      parameters: { type: 'object' },
      authorization: { feature: 'LEAF_EXAMPLE', permissions: ['READ'] },
    });
    await expect(
      scope.invoke('764', registration.id, 3, { recordId: 'r-1' }, authorization),
    ).resolves.toEqual({ groupId: '764', input: { recordId: 'r-1' } });
    expect(validateGroup).toHaveBeenCalledWith('764');
    expect(resolve).toHaveBeenCalledWith({ groupId: '764', authorization });
    expect(handler).toHaveBeenCalledWith({ groupId: '764' }, { recordId: 'r-1' });
  });

  it('rejects stale revisions and invalid arguments before execution', async () => {
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, () => undefined);
    const handler = jest.fn(async () => 'executed');
    scope.register({
      id: 'rc.example.record.read',
      revision: 2,
      source: 'example',
      authorization: { feature: 'LEAF_EXAMPLE', permissions: ['READ'] },
      schema: {
        jsonSchema: { type: 'object' },
        parse: (value: unknown) => {
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
          throw new Error('invalid');
        },
      },
      resolve: async () => ({ description: 'Read one record' }),
      invoke: handler,
    });

    await expect(scope.invoke('764', 'rc.example.record.read', 1, {})).rejects.toThrow(
      'CAPABILITY_REVISION_MISMATCH',
    );
    await expect(scope.invoke('764', 'rc.example.record.read', 2, null)).rejects.toThrow(
      'CAPABILITY_ARGUMENTS_INVALID',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not execute when a registered resolver or request scope is replaced during authorization', async () => {
    const locals: Record<string, unknown> = {};
    const scope = installRequestCapabilityScope(locals, () => undefined);
    let finishResolution!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishResolution = resolve;
    });
    const handler = jest.fn(async () => 'executed');
    const registration = {
      id: 'rc.example.record.read',
      revision: 1,
      source: 'example',
      authorization: { feature: 'LEAF_EXAMPLE', permissions: ['READ'] },
      schema: { jsonSchema: { type: 'object' }, parse: (value: unknown) => value },
      resolve: jest.fn(async () => {
        await pending;
        return { description: 'Read one record' };
      }),
      invoke: handler,
    };
    scope.register(registration);
    const invocation = scope.invoke('764', registration.id, 1, {});
    scope.resolvers.set(registration.id, async () => ({
      id: registration.id,
      revision: 1,
      source: 'replacement',
    }));
    finishResolution();
    await expect(invocation).rejects.toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
    expect(handler).not.toHaveBeenCalled();
  });
});
