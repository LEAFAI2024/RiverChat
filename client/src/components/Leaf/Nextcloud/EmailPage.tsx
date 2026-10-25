import EmailLayout from './EmailLayout';
import Workspace from './Workspace';

export default function EmailPage() {
  return <Workspace>{(connection) => <EmailLayout {...connection} />}</Workspace>;
}
