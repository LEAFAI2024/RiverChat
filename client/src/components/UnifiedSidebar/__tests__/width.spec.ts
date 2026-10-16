import { EXPANDED_MIN } from '../constants';
import { readSidebarWidth, storeSidebarWidth } from '../width';

describe('sidebar width preferences', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.removeItem('side:width');
  });

  it('preserves a valid user width and clamps small widths', () => {
    localStorage.setItem('side:width', String(EXPANDED_MIN + 100));
    expect(readSidebarWidth()).toBe(EXPANDED_MIN + 100);
    localStorage.setItem('side:width', '1');
    expect(readSidebarWidth()).toBe(EXPANDED_MIN);
  });

  it.each(['NaN', 'Infinity', '-Infinity', 'invalid', '-1', ''])(
    'rejects invalid saved width %s with a diagnostic',
    (value) => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      localStorage.setItem('side:width', value);
      expect(readSidebarWidth()).toBe(EXPANDED_MIN);
      expect(warning).toHaveBeenCalled();
    },
  );

  it('keeps rendering possible if storage reads are blocked', () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(readSidebarWidth()).toBe(EXPANDED_MIN);
    expect(warning).toHaveBeenCalled();
  });

  it('reports blocked writes without interrupting resize completion', () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    expect(() => storeSidebarWidth(EXPANDED_MIN)).not.toThrow();
    expect(warning).toHaveBeenCalled();
  });
});
