import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { hasCompletedLeafWorkspaceSetup } from '~/data-provider/Leaf/onboarding';
import { currentContext } from '~/data-provider/Leaf/context';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAuthContext } from '~/hooks/AuthContext';

/** Require an explicit setup completion and a server-confirmed workspace for LEAF accounts. */
export default function LeafWorkspaceGate({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  if (user?.provider !== 'leaf' || !user.id || !lifecycle) return children;
  if (!hasCompletedLeafWorkspaceSetup(user.id)) return <Navigate to="/setup" replace />;
  if (!lifecycle.context.data) return children;

  const room = currentContext(lifecycle.context.data).room;
  if (!room || room.state !== 'READY') return <Navigate to="/setup" replace />;
  return children;
}
