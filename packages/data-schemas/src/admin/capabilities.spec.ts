import {
  NativeScopeImportCapabilities,
  SystemCapabilities,
  hasImpliedCapability,
  isValidCapability,
} from './capabilities';

describe('native scope import capabilities', () => {
  it.each(Object.values(NativeScopeImportCapabilities))(
    'requires an explicit grant for %s and is excluded from ADMIN auto-seeding',
    (capability) => {
      expect(isValidCapability(capability)).toBe(true);
      expect(Object.values(SystemCapabilities)).not.toContain(capability);
      expect(hasImpliedCapability(Object.values(SystemCapabilities), capability)).toBe(false);
      expect(hasImpliedCapability([capability], capability)).toBe(true);
    },
  );

  it('does not make reviewer and importer grants interchangeable', () => {
    expect(
      hasImpliedCapability(
        [NativeScopeImportCapabilities.REVIEW],
        NativeScopeImportCapabilities.EXECUTE,
      ),
    ).toBe(false);
    expect(
      hasImpliedCapability(
        [NativeScopeImportCapabilities.EXECUTE],
        NativeScopeImportCapabilities.REVIEW,
      ),
    ).toBe(false);
  });
});

describe('isValidCapability', () => {
  it.each(Object.values(SystemCapabilities))('accepts base capability: %s', (cap) => {
    expect(isValidCapability(cap)).toBe(true);
  });

  it.each(['manage:configs:endpoints', 'read:configs:registration', 'manage:configs:speech'])(
    'accepts section-level capability: %s',
    (cap) => {
      expect(isValidCapability(cap)).toBe(true);
    },
  );

  it.each(['assign:configs:user', 'assign:configs:group', 'assign:configs:role'])(
    'accepts assignment capability: %s',
    (cap) => {
      expect(isValidCapability(cap)).toBe(true);
    },
  );

  it.each([
    '',
    'fake',
    'god:mode',
    'manage:configs:',
    'manage:configs: spaces',
    'manage:configs:a:b',
    'delete:configs:endpoints',
    'assign:configs:admin',
    'assign:configs:',
    'MANAGE:USERS',
    'manage:users:extra',
    'read:configs:end points',
  ])('rejects invalid capability: "%s"', (cap) => {
    expect(isValidCapability(cap)).toBe(false);
  });
});
