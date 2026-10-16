import { preflightWorkJson } from './payload';

describe('preflightWorkJson', () => {
  test('rejects a non-enumerable array toJSON function without invoking it', () => {
    const value: unknown[] = ['source'];
    const toJSON = jest.fn(() => ['rewritten']);
    Object.defineProperty(value, 'toJSON', { value: toJSON });

    expect(() => preflightWorkJson(value, 'INVALID_WORK_PAYLOAD', 1024, 100, true)).toThrow(
      'INVALID_WORK_PAYLOAD',
    );
    expect(toJSON).not.toHaveBeenCalled();
  });

  test('rejects an array toJSON accessor without invoking its getter', () => {
    const value: unknown[] = ['source'];
    const getter = jest.fn(() => ['rewritten']);
    Object.defineProperty(value, 'toJSON', { get: getter });

    expect(() => preflightWorkJson(value, 'INVALID_WORK_PAYLOAD', 1024, 100, true)).toThrow(
      'INVALID_WORK_PAYLOAD',
    );
    expect(getter).not.toHaveBeenCalled();
  });
});
