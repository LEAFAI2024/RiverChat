import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';

export default function AdminUsageLink() {
  const localize = useLocalize();
  return (
    <Button asChild variant="outline">
      <Link to="/admin/usage">{localize('com_ui_usage_open')}</Link>
    </Button>
  );
}
