import { getLanguageSyncTarget } from './englishOnly';

describe('LEAF English-only policy', () => {
  it('keeps English when the deployment marker is true before server config loads', () => {
    expect(
      getLanguageSyncTarget({
        lang: 'zh-Hant',
        startupConfig: undefined,
        startupConfigPending: true,
        deploymentPolicy: true,
      }),
    ).toBe('en');
  });

  it('uses English when LEAF login mode is enabled by server config', () => {
    expect(
      getLanguageSyncTarget({
        lang: 'zh-Hans',
        startupConfig: { leafLoginEnabled: true },
        startupConfigPending: false,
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
