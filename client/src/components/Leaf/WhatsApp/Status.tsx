import { Button } from '@librechat/client';
import { getWhatsAppErrorCode } from './errors';
import useLocalize from '~/hooks/useLocalize';

const nonRetryableErrorCodes = new Set([
  'SESSION_INVALID',
  'WHATSAPP_ACCOUNT_NOT_FOUND',
  'WHATSAPP_ACCOUNT_QUARANTINED',
  'WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY',
  'WHATSAPP_REVISION_CONFLICT',
  'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
]);

export default function Status({
  loading,
  error,
  retry,
  purpose = 'request',
}: {
  loading?: boolean;
  error?: unknown;
  retry?: () => void;
  purpose?: 'request' | 'sync' | 'history-refresh' | 'avatars';
}) {
  const localize = useLocalize();
  if (error) {
    const errorCode = getWhatsAppErrorCode(error);
    const migrationReadOnly =
      errorCode === 'WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY' ||
      errorCode === 'WHATSAPP_ACCOUNT_QUARANTINED';
    const sessionInvalid = errorCode === 'SESSION_INVALID';
    const canRetry = retry && !nonRetryableErrorCodes.has(errorCode ?? '');
    const syncStatus = purpose === 'sync';
    let messageKey: Parameters<typeof localize>[0];
    if (sessionInvalid) messageKey = 'com_ui_whatsapp_session_required';
    else if (migrationReadOnly) messageKey = 'com_ui_whatsapp_migration_read_only';
    else if (syncStatus || purpose === 'history-refresh') messageKey = 'com_ui_whatsapp_sync_error';
    else if (purpose === 'avatars') messageKey = 'com_ui_whatsapp_avatar_load_error';
    else messageKey = 'com_ui_whatsapp_error';
    return (
      <div
        role={syncStatus ? 'status' : 'alert'}
        className={syncStatus ? 'space-y-1' : 'space-y-2 p-4'}
      >
        <p>{localize(messageKey)}</p>
        {errorCode === 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED' && (
          <p>{localize('com_ui_whatsapp_schema_error')}</p>
        )}
        {errorCode === 'WHATSAPP_REVISION_CONFLICT' && (
          <p>{localize('com_ui_whatsapp_revision_error')}</p>
        )}
        {canRetry && (
          <Button variant="outline" size="sm" onClick={retry} disabled={loading}>
            {localize(syncStatus ? 'com_ui_whatsapp_sync_retry' : 'com_ui_whatsapp_retry')}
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
