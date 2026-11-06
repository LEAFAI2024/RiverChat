import { resolveFlatThreadFlag } from '../flag';

describe('resolveFlatThreadFlag', () => {
  it('keeps production on the virtualized renderer regardless of overrides', () => {
    expect(resolveFlatThreadFlag(false, 'false', 'false')).toBe(true);
    expect(resolveFlatThreadFlag(false, undefined, 'false')).toBe(true);
  });

  it('allows development renderer parity checks', () => {
    expect(resolveFlatThreadFlag(true, undefined, 'false')).toBe(false);
    expect(resolveFlatThreadFlag(true, 'false', null)).toBe(false);
    expect(resolveFlatThreadFlag(true, 'true', null)).toBe(true);
  });
});
