import { fetchUsageFxRates } from './adminUsage';

describe('fetchUsageFxRates', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns only the requested USD reference rates with their date', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { date: '2026-11-29', base: 'USD', quote: 'MYR', rate: 4.1184 },
        { date: '2026-11-29', base: 'USD', quote: 'SGD', rate: 1.29 },
        { date: '2026-11-29', base: 'USD', quote: 'TWD', rate: 32.974 },
      ],
    });

    await expect(fetchUsageFxRates()).resolves.toEqual({
      base: 'USD',
      date: '2026-11-29',
      rates: { MYR: 4.1184, SGD: 1.29, TWD: 32.974 },
    });
  });

  it('rejects incomplete or nonpositive rate responses', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { date: '2026-11-29', base: 'USD', quote: 'MYR', rate: 4.1184 },
        { date: '2026-11-29', base: 'USD', quote: 'SGD', rate: 0 },
        { date: '2026-11-29', base: 'USD', quote: 'TWD', rate: 32.974 },
      ],
    });

    await expect(fetchUsageFxRates()).rejects.toThrow('FX rates response was invalid');
  });
});
