import { getLanguageSyncTarget, resolveEnglishOnlyPolicy } from './englishOnly';

describe('LEAF English-only policy', () => {
  it('aborts a never-settling config read without blocking application startup', async () => {
    jest.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    const policy = resolveEnglishOnlyPolicy(
      (signal) => {
        requestSignal = signal;
        return new Promise(() => {});
      },
      false,
      5000,
    );
    try {
      expect(requestSignal?.aborted).toBe(false);
      jest.advanceTimersByTime(5000);
      await expect(policy).resolves.toBe(false);
      expect(requestSignal?.aborted).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('also bounds a response whose JSON body never settles', async () => {
    jest.useFakeTimers();
    const policy = resolveEnglishOnlyPolicy(
      async () => ({
        ok: true,
        json: () => new Promise(() => {}),
      }),
      false,
      5000,
    );
    try {
      await Promise.resolve();
      jest.advanceTimersByTime(5000);
      await expect(policy).resolves.toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses a successful config and clears its deadline', async () => {
    jest.useFakeTimers();
    try {
      await expect(
        resolveEnglishOnlyPolicy(async () => ({
          ok: true,
          json: async () => ({ leafLoginEnabled: true }),
        })),
      ).resolves.toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports a non-success response while retaining the deployment policy', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchConfig = jest.fn(async () => ({ ok: false, status: 503, json: async () => null }));

    try {
      await expect(resolveEnglishOnlyPolicy(fetchConfig)).resolves.toBe(false);
      expect(warning).toHaveBeenCalledWith(
        '[startup] Language config request failed; deployment language policy retained.',
        503,
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('reports a rejected config read instead of silently hiding the fallback', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('offline');
    const fetchConfig = jest.fn(async () => {
      throw error;
    });

    try {
      await expect(resolveEnglishOnlyPolicy(fetchConfig)).resolves.toBe(false);
      expect(warning).toHaveBeenCalledWith(
        '[startup] Language config could not be read; deployment language policy retained.',
        error,
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('keeps English when the deployment marker is true and config is non-2xx', async () => {
    const fetchConfig = jest.fn(async () => ({ ok: false, json: async () => null }));

    await expect(resolveEnglishOnlyPolicy(fetchConfig, true)).resolves.toBe(true);
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(
      getLanguageSyncTarget({
        lang: 'zh-Hant',
        startupConfig: undefined,
        startupConfigPending: true,
        deploymentPolicy: true,
      }),
    ).toBe('en');
  });

  it('keeps English when the marked deployment config request throws', async () => {
    const fetchConfig = jest.fn(async () => {
      throw new Error('config unavailable');
    });

    await expect(resolveEnglishOnlyPolicy(fetchConfig, true)).resolves.toBe(true);
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(
      getLanguageSyncTarget({
        lang: 'zh-Hans',
        startupConfig: undefined,
        startupConfigPending: false,
        deploymentPolicy: true,
      }),
    ).toBe('en');
  });

  it('does not apply saved language while an unmarked startup config is pending', () => {
    expect(
      getLanguageSyncTarget({
        lang: 'zh-Hant',
        startupConfig: undefined,
        startupConfigPending: true,
      }),
    ).toBeNull();
  });
});
