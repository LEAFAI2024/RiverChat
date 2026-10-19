import { RecoilRoot } from 'recoil';
import { act, render } from '@testing-library/react';
import LanguageSync from '../LanguageSync';

const mockChangeLanguageSafely = jest.fn();
let mockStartupConfig: { leafLoginEnabled?: boolean } | undefined;

jest.mock('~/locales/i18n', () => ({
  __esModule: true,
  default: { language: 'de' },
  changeLanguageSafely: (...args: unknown[]) => mockChangeLanguageSafely(...args),
  isLeafEnglishOnlyPolicy: false,
  normalizeLocale: (language: string) => language,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartupConfig, isLoading: false }),
}));

jest.mock('~/store', () => {
  const { atom } = jest.requireActual<typeof import('recoil')>('recoil');
  return {
    __esModule: true,
    default: {
      lang: atom({ key: 'language-sync-test-lang', default: 'fr-FR' }),
      languageLoading: atom({ key: 'language-sync-test-loading', default: false }),
    },
  };
});

function mount() {
  return render(
    <RecoilRoot>
      <LanguageSync />
    </RecoilRoot>,
  );
}

it('does not let a superseded language request overwrite the current document policy', async () => {
  const pending: Array<() => void> = [];
  mockStartupConfig = { leafLoginEnabled: true };
  mockChangeLanguageSafely.mockImplementation(
    () => new Promise<void>((resolve) => pending.push(resolve)),
  );
  document.documentElement.lang = 'de';
  document.documentElement.dir = 'rtl';
  document.documentElement.setAttribute('translate', 'no');

  const view = mount();
  expect(mockChangeLanguageSafely).toHaveBeenNthCalledWith(1, 'en');

  mockStartupConfig = { leafLoginEnabled: false };
  view.rerender(
    <RecoilRoot>
      <LanguageSync />
    </RecoilRoot>,
  );
  expect(mockChangeLanguageSafely).toHaveBeenNthCalledWith(2, 'fr-FR');

  await act(async () => {
    pending[0]();
    await Promise.resolve();
  });

  expect(document.documentElement.lang).toBe('de');
  expect(document.documentElement.dir).toBe('rtl');
  expect(document.documentElement).toHaveAttribute('translate', 'no');

  await act(async () => {
    pending[1]();
    await Promise.resolve();
  });
});
