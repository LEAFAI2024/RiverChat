import { useAuthContext } from '~/hooks';
import EmailLayout from './EmailLayout';
import Workspace from './Workspace';

export default function EmailPage() {
  const { user } = useAuthContext();
  return (
    <Workspace>
      {(connection) => (user?.id ? <EmailLayout {...connection} userId={user.id} /> : null)}
    </Workspace>
  );
}
