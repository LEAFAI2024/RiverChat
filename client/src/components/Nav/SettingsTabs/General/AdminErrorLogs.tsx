import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';

export default function AdminErrorLogsLink() {
  const localize = useLocalize();
  return (
    <Button asChild variant="outline">
      <Link to="/admin/errors">{localize('com_ui_error_logs_open')}</Link>
    </Button>
  );
}
