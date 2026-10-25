import FilesLayout from './FilesLayout';
import Workspace from './Workspace';

export default function FilesPage() {
  return <Workspace>{(connection) => <FilesLayout {...connection} />}</Workspace>;
}
