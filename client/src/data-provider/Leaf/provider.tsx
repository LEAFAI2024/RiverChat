import { createContext, useContext, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '@librechat/client';
import type { ReactNode } from 'react';
import { LeafComposerProvider, NativeComposerBoundary } from './composer-provider';
import { canRecheckRemoteLeafLogin, getLeafSessionState } from './session';
import { setLeafRequestProviderActive } from './requestLifetime';
import RcSelectionBootstrap from './RcSelectionBootstrap';
import { useLeafContext, useLeafRefresh } from './hooks';
import RcAutoSetup from '~/components/Leaf/RcAutoSetup';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

type Lifecycle = {
  accountId: string;
  context: ReturnType<typeof useLeafContext>;
  refresh: ReturnType<typeof useLeafRefresh>;
};
const LifecycleContext = createContext<Lifecycle | null>(null);

function AccountLifecycle({ accountId, children }: { accountId: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const localize = useLocalize();
  const { logout } = useAuthContext();
  const context = useLeafContext(accountId);
  const refresh = useLeafRefresh(accountId, !!context.data && !context.locked);
  const recheckRequested = useRef(false);
  useEffect(() => {
    const recheck = () => {
      if (recheckRequested.current || !canRecheckRemoteLeafLogin()) return;
      recheckRequested.current = true;
      // A new document must verify native auth and the LEAF bridge before rendering protected data.
      window.location.reload();
    };
    window.addEventListener('leaf:remote-ready', recheck);
    return () => window.removeEventListener('leaf:remote-ready', recheck);
  }, []);
  const value = { accountId, context, refresh };
  const isSetupRoute = ['/setup', '/onboarding'].includes(pathname.replace(/\/+$/, ''));
  if (
    isSetupRoute &&
    (!context.locked || getLeafSessionState() === 'uninitialized') &&
    (!context.data || getLeafSessionState() === 'uninitialized')
  ) {
    return (
      <LifecycleContext.Provider value={value}>
        <NativeComposerBoundary>{children}</NativeComposerBoundary>
      </LifecycleContext.Provider>
    );
  }
  let content: ReactNode;
  if (context.locked && getLeafSessionState() === 'uninitialized') {
    content = (
      <div className="p-2">
        <progress aria-label={localize('com_ui_loading')} className="w-full" />
      </div>
    );
  } else if (context.locked) {
    content = (
      <div role="alert" className="text-text-primary p-2 text-sm">
        {localize('com_ui_leaf_session_locked')}
        <p>{localize('com_ui_leaf_reauth_draft_warning')}</p>
        <Button variant="outline" onClick={() => void logout('/login')}>
          {localize('com_ui_leaf_reauth_action')}
        </Button>
      </div>
    );
  } else if (!context.data) {
    content = (
      <div role="status" className="text-text-secondary p-2 text-sm">
        {localize(context.isError ? 'com_ui_leaf_context_failed' : 'com_ui_loading')}
        {context.isError && (
          <Button variant="outline" onClick={() => void context.refetch()}>
            {localize('com_ui_leaf_retry')}
          </Button>
        )}
      </div>
    );
  } else {
    content = (
      <>
        <RcAutoSetup accountId={accountId} room={context.data.room} />
        <RcSelectionBootstrap accountId={accountId} />
        <LeafComposerProvider context={context.data}>{children}</LeafComposerProvider>
      </>
    );
  }
  return <LifecycleContext.Provider value={value}>{content}</LifecycleContext.Provider>;
}

export function LeafLifecycleProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated } = useAuthContext();
  useEffect(() => {
    const active = isAuthenticated && user?.provider === 'leaf';
    setLeafRequestProviderActive(active);
    return () => setLeafRequestProviderActive(false);
  }, [isAuthenticated, user?.id, user?.provider]);
  if (!isAuthenticated || user?.provider !== 'leaf')
    return <NativeComposerBoundary>{children}</NativeComposerBoundary>;
  return (
    <AccountLifecycle key={user.id} accountId={user.id}>
      {children}
    </AccountLifecycle>
  );
}

export function useLeafLifecycle(accountId: string): Lifecycle {
  const context = useContext(LifecycleContext);
  if (!context || context.accountId !== accountId) throw new Error('LEAF_LIFECYCLE_OWNER_MISSING');
  return context;
}

export function useOptionalLeafLifecycle() {
  return useContext(LifecycleContext);
}
