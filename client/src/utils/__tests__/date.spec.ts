import i18n from 'i18next';
import type { TOptions } from 'i18next';
import { formatDate } from '~/components/Nav/SettingsTabs/ApiKeys/utils';
import { formatKeyExpiryLabel } from '~/components/Input/SetKeyDialog/utils';
import { formatDisplayDate, formatDisplayDateTime } from '../date';

const timestamp = '2026-09-29T17:04:05Z';
const dateOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
};

describe('application-locale date display with real Intl', () => {
  beforeEach(() => {
    jest.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    jest.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW']);
  });
  afterEach(() => jest.restoreAllMocks());

  test.each(['en', 'fr', 'zh-Hant'])(
    'API key date follows %s app, not Chinese browser',
    async (locale) => {
      await i18n.init({
        lng: locale,
        resources: { [locale]: { translation: { probe: 'synthetic locale probe' } } },
      });
      expect(navigator.language).toBe('zh-TW');
      expect(formatDate(timestamp)).toBe(
        new Date(timestamp).toLocaleDateString(locale, dateOptions),
      );
    },
  );

  test.each(['en', 'fr', 'zh-Hant'])(
    'key expiry label follows %s app with date and time',
    async (locale) => {
      await i18n.init({
        lng: locale,
        resources: { [locale]: { translation: { probe: 'synthetic locale probe' } } },
      });
      const localize = jest.fn(
        (_key: string, options?: TOptions) => `Synthetic expiry ${options?.[0]}`,
      );
      const expected = new Date(timestamp).toLocaleString(locale);
      expect(formatKeyExpiryLabel(localize, timestamp)).toBe(`Synthetic expiry ${expected}`);
      expect(localize).toHaveBeenCalledWith('com_endpoint_config_key_encryption', { 0: expected });
    },
  );

  test('API key invalid-date behavior stays unchanged', () => {
    expect(formatDate('invalid synthetic timestamp')).toBe('');
  });

  test.each(['en', 'fr', 'zh-Hant'])(
    'shared helpers preserve date/time options and timezone in %s',
    async (locale) => {
      await i18n.init({
        lng: locale,
        resources: { [locale]: { translation: { probe: 'synthetic locale probe' } } },
      });
      const date = new Date(timestamp);
      const originalTime = date.getTime();
      const options: Intl.DateTimeFormatOptions = {
        ...dateOptions,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'UTC',
      };
      expect(formatDisplayDate(date, options)).toBe(date.toLocaleDateString(locale, options));
      expect(formatDisplayDateTime(date, options)).toBe(date.toLocaleString(locale, options));
      expect(date.getTime()).toBe(originalTime);
    },
  );

  test('resolved language takes priority over requested language', async () => {
    await i18n.init({
      lng: 'de',
      fallbackLng: 'en',
      resources: { en: { translation: { probe: 'synthetic locale probe' } } },
    });
    expect(i18n.language).toBe('de');
    expect(i18n.resolvedLanguage).toBe('en');
    expect(formatDisplayDate(new Date(timestamp), dateOptions)).toBe(
      new Date(timestamp).toLocaleDateString('en', dateOptions),
    );
  });

  test('language is used before resource resolution without reverting to browser locale', async () => {
    await i18n.init({ lng: 'fr', fallbackLng: false, resources: {} });
    expect(i18n.resolvedLanguage).toBeUndefined();
    expect(formatDisplayDateTime(new Date(timestamp))).toBe(
      new Date(timestamp).toLocaleString('fr'),
    );
  });

  test('formatting observes application language changes without caching the old locale', async () => {
    await i18n.init({
      lng: 'en',
      resources: {
        en: { translation: { probe: 'synthetic locale probe' } },
        fr: { translation: { probe: 'sonde synthétique' } },
      },
    });
    const date = new Date(timestamp);
    expect(formatDisplayDateTime(date)).toBe(date.toLocaleString('en'));
    await i18n.changeLanguage('fr');
    expect(formatDisplayDateTime(date)).toBe(date.toLocaleString('fr'));
  });

  test('shared helpers retain native invalid-date behavior', async () => {
    await i18n.init({
      lng: 'en',
      resources: { en: { translation: { probe: 'synthetic locale probe' } } },
    });
    const date = new Date('invalid synthetic timestamp');
    expect(formatDisplayDate(date)).toBe(date.toLocaleDateString('en'));
    expect(formatDisplayDateTime(date)).toBe(date.toLocaleString('en'));
  });
});
