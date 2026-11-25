import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { currentContext } from "~/data-provider/Leaf/context";
import { useOptionalLeafLifecycle } from "~/data-provider/Leaf/provider";
import { useAuthContext } from "~/hooks/AuthContext";

/** Keep LEAF users out of the main application until a workspace is server-confirmed. */
export default function LeafWorkspaceGate({
  children,
}: {
  children: ReactNode;
}) {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  if (user?.provider !== "leaf" || !lifecycle?.context.data) return children;

  const room = currentContext(lifecycle.context.data).room;
  if (!room || room.state !== "READY") return <Navigate to="/setup" replace />;
  return children;
}
