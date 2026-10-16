import { isAxiosError } from 'axios';
import { Button } from '@librechat/client';
import useLocalize from '~/hooks/useLocalize';

export default function Status({
  loading,
  error,
  retry,
}: {
  loading?: boolean;
  error?: Error | null;
  retry?: () => void;
}) {
  const localize = useLocalize();
  if (error) {
    const detail =
      isAxiosError<{ error_code?: string }>(error) &&
      typeof error.response?.data?.error_code === 'string'
        ? error.response.data.error_code
        : error.message;
    return (
      <div role="alert" className="space-y-2 p-4">
        <p>{localize('com_ui_whatsapp_error')}</p>
        {detail === 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED' && (
          <p>{localize('com_ui_whatsapp_schema_error')}</p>
        )}
        {detail === 'WHATSAPP_REVISION_CONFLICT' && (
          <p>{localize('com_ui_whatsapp_revision_error')}</p>
        )}
        <p className="break-words text-sm text-text-secondary">{detail}</p>
        {retry && (
          <Button variant="outline" size="sm" onClick={retry} disabled={loading}>
            {localize('com_ui_whatsapp_retry')}
          </Button>
        )}
      </div>
    );
  }
  return loading ? (
    <p role="status" className="p-4">
      {localize('com_ui_loading')}
    </p>
  ) : null;
}
