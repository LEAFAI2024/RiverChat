import CalendarLayout from './CalendarLayout';
import Workspace from './Workspace';

export default function CalendarPage() {
  return <Workspace>{(connection) => <CalendarLayout {...connection} />}</Workspace>;
}
