import { Outlet } from 'react-router-dom';
import { LeafLifecycleProvider } from '~/data-provider/Leaf/provider';
import { AuthContextProvider } from '~/hooks/AuthContext';
import { ApiErrorWatcher } from '~/components/Auth';
import WithRum from '~/lib/rum/WithRum';

export default function AuthLayout() {
  return (
    <AuthContextProvider>
      <LeafLifecycleProvider>
        <WithRum>
          <Outlet />
        </WithRum>
        <ApiErrorWatcher />
      </LeafLifecycleProvider>
    </AuthContextProvider>
  );
}
