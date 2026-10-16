import { Outlet } from 'react-router-dom';
import { useAuthContext } from '~/hooks';
import { AuthPending } from '~/hooks/AuthContext';

export default function DashboardRoute() {
  const { isAuthenticated } = useAuthContext();

  if (!isAuthenticated) {
    return <AuthPending />;
  }

  return <Outlet />;
}
