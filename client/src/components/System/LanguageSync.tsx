import { useEffect } from 'react';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import i18n, {
  changeLanguageSafely,
  isLeafEnglishOnlyPolicy,
  normalizeLocale,
} from '~/locales/i18n';
import { getLanguageSyncTarget } from '~/locales/englishOnly';
import { useGetStartupConfig } from '~/data-provider';
import store from '~/store';

export default function LanguageSync() {
  const lang = useRecoilValue(store.lang);
  const setLanguageLoading = useSetRecoilState(store.languageLoading);
  const { data: startupConfig, isLoading: isStartupConfigLoading } = useGetStartupConfig();
  const englishOnly = isLeafEnglishOnlyPolicy || startupConfig?.leafLoginEnabled === true;
  const effectiveLanguage = getLanguageSyncTarget({
    lang,
    startupConfig,
    startupConfigPending: isStartupConfigLoading,
    deploymentPolicy: isLeafEnglishOnlyPolicy,
  });

  useEffect(() => {
    if (effectiveLanguage === null) {
      return;
    }

    if (i18n.language === normalizeLocale(effectiveLanguage)) {
      if (englishOnly) {
        document.documentElement.lang = 'en';
        document.documentElement.dir = 'ltr';
        document.documentElement.removeAttribute('translate');
      }
      setLanguageLoading(false);
      return;
    }

    let isCurrentRequest = true;
    setLanguageLoading(true);

    changeLanguageSafely(effectiveLanguage)
      .catch((error) => {
        console.error('[i18n] Failed to change language', error);
      })
      .finally(() => {
        if (!isCurrentRequest) {
          return;
        }
        if (englishOnly) {
          document.documentElement.lang = 'en';
          document.documentElement.dir = 'ltr';
        }
        document.documentElement.removeAttribute('translate');
        setLanguageLoading(false);
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [effectiveLanguage, englishOnly, setLanguageLoading]);

  return null;
}
