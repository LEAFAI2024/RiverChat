import { FoundationError } from './types';
import { parseAccess, hasPermission } from './permissions';
import { payloadHash } from './service';
import { accessFixture } from './fixtures';

describe('source permissions', () => {
  describe('user-confirmed formal disabled_only source contract', () => {
    const emptyDenials = () => {
      const payload = accessFixture();
      payload.return_mode = 'disabled_only';
      payload.packages[0].modules = [];
      return payload;
    };
    test.each(['read', 'analyze', 'draft'] as const)(
      'valid empty denial list permits %s without inventing permission rows',
      (capability) => {
        const payload = parseAccess(emptyDenials(), '1', '1');
        expect(payload.return_mode).toBe('disabled_only');
        expect(payload.packages[0].modules).toEqual([]);
        expect(hasPermission(payload, { moduleCode: 'MODULE__PMS', capability })).toBe(true);
      },
    );
    test.each(['submit', 'approve', 'execute'] as const)('never grants %s', (capability) => {
      expect(hasPermission(emptyDenials(), { moduleCode: 'MODULE__PMS', capability })).toBe(false);
    });
    test('optional marker omission does not change the confirmed endpoint contract or source', () => {
      const payload = emptyDenials();
      delete payload.return_mode;
      const parsed = parseAccess(payload, '1', '1');
      expect(parsed).not.toHaveProperty('return_mode');
      expect(
        hasPermission(parsed, {
          moduleCode: 'MODULE__PMS',
          capability: 'read',
        }),
      ).toBe(true);
    });
    test.each(['', null, 'enabled_only', 'mostly_enabled', false])(
      'rejects unconfirmed return mode %p',
      (return_mode) => {
        expect(() => parseAccess({ ...emptyDenials(), return_mode }, '1', '1')).toThrow(
          'INVALID_ACCESS_RESPONSE',
        );
      },
    );
    test('valid marker does not bypass identity, membership or role validation', () => {
      const payload = emptyDenials();
      expect(() => parseAccess(payload, '2', '1')).toThrow('ACCESS_IDENTITY_MISMATCH');
      expect(() => parseAccess(payload, '1', '2')).toThrow('ACCESS_IDENTITY_MISMATCH');
      expect(() => parseAccess({ ...payload, packages: [] }, '1', '1')).toThrow(
        'ACCESS_NO_GROUP_ACCESS',
      );
      payload.packages[0].roles = [];
      expect(() => parseAccess(payload, '1', '1')).toThrow('AMBIGUOUS_ACCESS_RESPONSE');
    });
    test('absent module and feature allow; scalar all is not an ancestor denial', () => {
      const payload = accessFixture();
      payload.return_mode = 'disabled_only';
      const request = {
        moduleCode: 'MODULE__PMS',
        featureCode: 'not-listed',
        capability: 'read' as const,
      };
      expect(hasPermission(payload, request)).toBe(true);
      expect(hasPermission(payload, { ...request, moduleCode: 'not-listed' })).toBe(true);
      payload.packages[0].modules[0].submodules[0].actions.disabled = 'all';
      expect(hasPermission(payload, request)).toBe(true);
      payload.packages[0].modules[0].actions.disabled = 'all';
      expect(hasPermission(payload, { ...request, featureCode: 'FEATURE_DIRECT' })).toBe(true);
    });
    test('unconfirmed array-all semantics cannot grant that feature or override sibling rights', () => {
      const payload = accessFixture();
      payload.return_mode = 'disabled_only';
      payload.packages[0].modules[0].submodules[0].features[0].actions.disabled = ['all'];
      expect(
        hasPermission(payload, {
          moduleCode: 'MODULE__PMS',
          featureCode: 'FEATURE_DIRECT',
          capability: 'read',
        }),
      ).toBe(false);
      expect(
        hasPermission(payload, {
          moduleCode: 'MODULE__PMS',
          featureCode: 'FEATURE__PMS__MANAGE_ASSET__ALL_ASSET__ALL_ASSET',
          capability: 'read',
        }),
      ).toBe(true);
    });
    test.each([' MODULE__PMS', 'MODULE__PMS '])(
      'rejects a permission request with padded module code %j',
      (moduleCode) => {
        expect(hasPermission(emptyDenials(), { moduleCode, capability: 'read' })).toBe(false);
      },
    );
    test.each([' FEATURE_DIRECT', 'FEATURE_DIRECT '])(
      'rejects a permission request with padded feature code %j',
      (featureCode) => {
        expect(
          hasPermission(accessFixture(), {
            moduleCode: 'MODULE__PMS',
            featureCode,
            capability: 'read',
          }),
        ).toBe(false);
      },
    );
    test.each([' MODULE__PMS', 'MODULE__PMS '])(
      'rejects a source permission payload with padded code %j',
      (code) => {
        const payload = accessFixture();
        payload.packages[0].modules[0].code = code;
        expect(() => parseAccess(payload, '1', '1')).toThrow('INVALID_ACCESS_RESPONSE');
      },
    );
    test('mode is included in the durable snapshot hash', () => {
      const payload = accessFixture();
      expect(payloadHash({ ...payload, return_mode: 'disabled_only' })).not.toBe(
        payloadHash(payload),
      );
    });
  });
  test('verifies identity and full hierarchy', () => {
    expect(parseAccess(accessFixture(), '1', '1').packages[0].roles[0].role_code).toBe(
      'ROLE_COMMUNITY_MANAGER',
    );
    expect(() => parseAccess(accessFixture(), '2', '1')).toThrow('ACCESS_IDENTITY_MISMATCH');
    expect(() => parseAccess(accessFixture(), '1', '2')).toThrow('ACCESS_IDENTITY_MISMATCH');
  });
  test.each([undefined, null, {}, { user_id: '1', group_id: '1', packages: null }])(
    'rejects missing response fields %p',
    (value) => {
      expect(() => parseAccess(value, '1', '1')).toThrow('INVALID_ACCESS_RESPONSE');
    },
  );
  test('rejects a whitespace-only MCP role instead of treating it as a valid role', () => {
    const payload = accessFixture();
    payload.packages[0].modules = [];
    payload.packages[0].roles[0].role_code = ' ';
    expect(() => parseAccess(payload, '1', '1')).toThrow('INVALID_ACCESS_RESPONSE');
  });
  test.each(['role_name', 'package_code', 'package_name'] as const)(
    'rejects whitespace-only %s without normalizing source data',
    (field) => {
      const payload = accessFixture();
      if (field === 'role_name') payload.packages[0].roles[0].role_name = ' ';
      if (field === 'package_code') payload.packages[0].package_code = ' ';
      if (field === 'package_name') payload.packages[0].package_name = ' ';
      expect(() => parseAccess(payload, '1', '1')).toThrow('INVALID_ACCESS_RESPONSE');
    },
  );
  test.each(['unknown', 'approve', false, null, ['submit', 'unknown']])(
    'rejects unknown disabled semantics %p',
    (disabled) => {
      const payload = accessFixture();
      const modified = {
        ...payload,
        packages: [
          {
            ...payload.packages[0],
            modules: [{ ...payload.packages[0].modules[0], actions: { disabled } }],
          },
        ],
      };
      expect(() => parseAccess(modified, '1', '1')).toThrow('INVALID_ACCESS_RESPONSE');
    },
  );
  test('preserves source-confirmed empty tokens and treats exact scalar all as consent', () => {
    const payload = accessFixture();
    const mod = payload.packages[0].modules[0];
    mod.actions.disabled = 'all';
    mod.submodules[0].actions.disabled = '';
    mod.submodules[0].features[0].actions.disabled = '';
    const parsed = parseAccess(payload, '1', '1');
    expect(parsed.packages[0].modules[0].submodules[0].features[0].actions.disabled).toBe('');
    expect(
      hasPermission(parsed, {
        moduleCode: mod.code,
        featureCode: 'FEATURE_DIRECT',
        capability: 'read',
      }),
    ).toBe(true);
  });
  test.each([' ', [''], undefined])('rejects unverified empty-token variants %p', (disabled) => {
    const payload = accessFixture();
    const mod = payload.packages[0].modules[0];
    expect(() =>
      parseAccess(
        {
          ...payload,
          packages: [{ ...payload.packages[0], modules: [{ ...mod, actions: { disabled } }] }],
        },
        '1',
        '1',
      ),
    ).toThrow('INVALID_ACCESS_RESPONSE');
  });
  test('empty packages denies only this group', () => {
    expect(() => parseAccess({ user_id: '1', group_id: '1', packages: [] }, '1', '1')).toThrow(
      'ACCESS_NO_GROUP_ACCESS',
    );
  });
  test.each(['submit', 'approve', 'execute'] as const)(
    'never grants side effect %s',
    (capability) => {
      expect(hasPermission(accessFixture(), { moduleCode: 'MODULE__PMS', capability })).toBe(false);
    },
  );
  test.each(['read', 'analyze', 'draft'] as const)(
    'permits computation on readable source %s',
    (capability) => {
      expect(
        hasPermission(accessFixture(), {
          moduleCode: 'MODULE__PMS',
          featureCode: 'FEATURE_DIRECT',
          capability,
        }),
      ).toBe(true);
    },
  );
  test('scalar parent all allows readable feature and category paths', () => {
    const payload = accessFixture();
    payload.packages[0].modules[0].actions.disabled = 'all';
    expect(
      hasPermission(payload, {
        moduleCode: 'MODULE__PMS',
        featureCode: 'FEATURE_DIRECT',
        capability: 'read',
      }),
    ).toBe(true);
    expect(
      hasPermission(payload, {
        moduleCode: 'MODULE__PMS',
        featureCode: 'FEATURE__PMS__MANAGE_ASSET__ALL_ASSET__ALL_ASSET',
        capability: 'read',
      }),
    ).toBe(true);
  });
  test('unlisted feature has no reported restriction; duplicate module still rejects', () => {
    const payload = accessFixture();
    expect(
      hasPermission(payload, {
        moduleCode: 'MODULE__PMS',
        featureCode: 'missing',
        capability: 'read',
      }),
    ).toBe(true);
    payload.packages[0].modules.push(payload.packages[0].modules[0]);
    expect(() => parseAccess(payload, '1', '1')).toThrow('AMBIGUOUS_ACCESS_RESPONSE');
  });
  test('missing actions cannot grant', () => {
    const payload = accessFixture();
    const mod = payload.packages[0].modules[0];
    expect(() =>
      parseAccess(
        { ...payload, packages: [{ ...payload.packages[0], modules: [{ ...mod, actions: {} }] }] },
        '1',
        '1',
      ),
    ).toThrow('INVALID_ACCESS_RESPONSE');
  });
  test.each(['read', 'analyze', 'draft'] as const)(
    'exact scalar all on every level grants %s without erasing source values',
    (capability) => {
      const payload = accessFixture();
      const mod = payload.packages[0].modules[0];
      mod.actions.disabled = 'all';
      const sub = mod.submodules[0];
      sub.actions.disabled = 'all';
      sub.features[0].actions.disabled = 'all';
      sub.categories[0].actions.disabled = 'all';
      sub.categories[0].features[0].actions.disabled = 'all';
      const parsed = parseAccess(payload, '1', '1');
      expect(hasPermission(parsed, { moduleCode: mod.code, capability })).toBe(true);
      expect(
        hasPermission(parsed, {
          moduleCode: mod.code,
          featureCode: sub.features[0].code,
          capability,
        }),
      ).toBe(true);
      expect(
        hasPermission(parsed, {
          moduleCode: mod.code,
          featureCode: sub.categories[0].features[0].code,
          capability,
        }),
      ).toBe(true);
      expect(parsed.packages[0].modules[0].actions.disabled).toBe('all');
    },
  );
  test.each(['submit', 'approve', 'execute'] as const)(
    'scalar all does not enable an unimplemented side-effect adapter %s',
    (capability) => {
      const payload = accessFixture();
      payload.packages[0].modules[0].actions.disabled = 'all';
      expect(hasPermission(payload, { moduleCode: 'MODULE__PMS', capability })).toBe(false);
    },
  );
  test('parent scalar all does not bypass an unconfirmed child array or missing action fields', () => {
    const payload = accessFixture();
    const mod = payload.packages[0].modules[0];
    mod.actions.disabled = 'all';
    mod.submodules[0].features[0].actions.disabled = ['all'];
    expect(
      hasPermission(parseAccess(payload, '1', '1'), {
        moduleCode: mod.code,
        featureCode: 'FEATURE_DIRECT',
        capability: 'read',
      }),
    ).toBe(false);
    expect(() =>
      parseAccess(
        { ...payload, packages: [{ ...payload.packages[0], modules: [{ ...mod, actions: {} }] }] },
        '1',
        '1',
      ),
    ).toThrow('INVALID_ACCESS_RESPONSE');
  });
  test('jsonb key reorder does not change the source hash', () => {
    const payload = accessFixture();
    const reordered = {
      packages: payload.packages,
      group_id: payload.group_id,
      user_id: payload.user_id,
    };
    expect(payloadHash(payload)).toBe(payloadHash(reordered));
  });
  test('failures have explicit codes', () => {
    const error = new FoundationError('PERMISSION_DENIED');
    expect(error.message).toBe(error.code);
  });
  test('malformed permission requests fail closed instead of matching an absent denial', () => {
    const payload = accessFixture();
    const invalidRequests: unknown[] = [
      null,
      {},
      { moduleCode: 0, capability: 'read' },
      { moduleCode: ' ', capability: 'read' },
      { moduleCode: 'MODULE__PMS', featureCode: {}, capability: 'read' },
      { moduleCode: 'MODULE__PMS', featureCode: ' ', capability: 'read' },
      { moduleCode: 'MODULE__PMS', capability: 'submit' },
    ];

    for (const request of invalidRequests) {
      expect(Reflect.apply(hasPermission, undefined, [payload, request])).toBe(false);
    }
  });
});
