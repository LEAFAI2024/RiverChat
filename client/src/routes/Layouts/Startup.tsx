import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import type { TStartupConfig } from 'librechat-data-provider';
import {
  DEFAULT_APP_TITLE,
  setDocumentTitle,
  getPostLoginRedirect,
  getDefaultChatDestination,
  isRequiredTwoFactorSetupRoute,
} from '~/utils';
import { TranslationKeys, useLocalize } from '~/hooks';
import { useGetStartupConfig } from '~/data-provider';
import AuthLayout from '~/components/Auth/AuthLayout';

const headerMap: Record<string, TranslationKeys> = {
  '/login': 'com_auth_welcome_back',
  '/register': 'com_auth_create_account',
  '/forgot-password': 'com_auth_reset_password',
  '/reset-password': 'com_auth_reset_password',
  '/login/2fa': 'com_auth_verify_your_identity',
  '/login/2fa/setup': 'com_auth_two_factor_setup_required',
};

export default function StartupLayout({
  isAuthenticated,
  provider,
}: {
  isAuthenticated?: boolean;
  provider?: string;
}) {
  const [error, setError] = useState<TranslationKeys | null>(null);
  const [headerText, setHeaderText] = useState<TranslationKeys | null>(null);
  const [startupConfig, setStartupConfig] = useState<TStartupConfig | null>(null);
  const {
    data,
    isFetching,
    error: startupConfigError,
    refetch,
  } = useGetStartupConfig({
    enabled: isAuthenticated ? startupConfig === null : true,
  });
  const localize = useLocalize();
  const navigate = useNavigate();
  const location = useLocation();

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  /**
   * Only an already-authenticated arrival is this layout's to redirect. When authentication
   * completes while an auth route is mounted, the auth context has already consumed the pending
   * destination and navigated there; re-resolving it here would find nothing left and replace that
   * destination with `/c/new`. Mandatory enrollment is the one arrival that stays put: the user
   * holding a setup token is authenticated precisely until they enroll, so sending them on would
   * bounce them straight back out of the screen the server is demanding they complete.
   */
  useEffect(() => {
    if (!isAuthenticated || isRequiredTwoFactorSetupRoute()) {
      return;
    }
    const destination =
      getPostLoginRedirect(new URLSearchParams(window.location.search)) ??
      getDefaultChatDestination(provider);
    navigateRef.current(destination, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design; see comment above
  }, []);

  useEffect(() => {
    if (data) {
      setStartupConfig(data);
    }
  }, [data]);

  useEffect(() => {
    setDocumentTitle(startupConfig?.appTitle || DEFAULT_APP_TITLE, true);
  }, [startupConfig?.appTitle]);

  useEffect(() => {
    setError(null);
    setHeaderText(null);
  }, [location.pathname]);

  const contextValue = {
    error,
    setError,
    headerText,
    setHeaderText,
    startupConfigError,
    startupConfig,
    isFetching,
  };

  return (
    <AuthLayout
      header={headerText ? localize(headerText) : localize(headerMap[location.pathname])}
      isFetching={isFetching}
      startupConfig={startupConfig}
      startupConfigError={startupConfigError}
      pathname={location.pathname}
      error={error}
    >
      {!startupConfig && !startupConfigError && (
        <div role="status" aria-live="polite" className="text-text-primary flex items-center gap-2">
          <Spinner />
          <span>{localize('com_ui_loading')}</span>
        </div>
      )}
      {startupConfigError != null && (
        <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      )}
      <Outlet context={contextValue} />
    </AuthLayout>
  );
}
