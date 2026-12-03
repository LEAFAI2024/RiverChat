import { Navigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { currentContext } from '~/data-provider/Leaf/context';
import { useAuthContext } from '~/hooks/AuthContext';

/** New LEAF accounts complete setup once; pre-feature accounts without the field remain legacy users. */
export default function LeafWorkspaceGate({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  if (user?.onboardingStatus === 'required') return <Navigate to="/onboarding" replace />;
  if (user?.provider !== 'leaf' || !user.id || !lifecycle) return children;
  if (
    user.leafWorkspaceSetupStatus !== undefined &&
    user.leafWorkspaceSetupStatus !== 'complete'
  ) {
    return <Navigate to="/setup" replace />;
  }
  if (user.leafWorkspaceSetupStatus === 'complete') return children;
  if (!lifecycle.context.data) return children;

  const room = currentContext(lifecycle.context.data).room;
  if (!room || room.state !== 'READY') return <Navigate to="/setup" replace />;
  return children;
}
