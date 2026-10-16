import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@librechat/client';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';
import { useLeafContext, useLeafRefresh } from './hooks';
import { LeafComposerProvider, NativeComposerBoundary } from './composer-provider';

type Lifecycle = {
  accountId: string;
  context: ReturnType<typeof useLeafContext>;
  refresh: ReturnType<typeof useLeafRefresh>;
};
const LifecycleContext = createContext<Lifecycle | null>(null);

function AccountLifecycle({ accountId, children }: { accountId: string; children: ReactNode }) {
  const localize = useLocalize();
  const { logout } = useAuthContext();
  const context = useLeafContext(accountId);
  const refresh = useLeafRefresh(accountId, !!context.data && !context.locked);
  const value = { accountId, context, refresh };
  let content: ReactNode;
  if (context.locked) {
    content = (
      <div role="alert" className="p-2 text-sm text-text-primary">
        {localize('com_ui_leaf_session_locked')}
        <Button variant="outline" onClick={() => logout()}>
          {localize('com_nav_log_out')}
        </Button>
      </div>
    );
  } else if (!context.data) {
    content = (
      <div role="status" className="p-2 text-sm text-text-secondary">
        {localize(context.isError ? 'com_ui_leaf_context_failed' : 'com_ui_loading')}
        {context.isError && (
          <Button variant="outline" onClick={() => void context.refetch()}>
            {localize('com_ui_leaf_retry')}
          </Button>
        )}
      </div>
    );
  } else {
    content = <LeafComposerProvider context={context.data}>{children}</LeafComposerProvider>;
  }
  return <LifecycleContext.Provider value={value}>{content}</LifecycleContext.Provider>;
}

export function LeafLifecycleProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated } = useAuthContext();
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
