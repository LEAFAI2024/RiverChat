import { Alert } from '@librechat/client';
import { useApiErrorBoundary } from '~/hooks/ApiErrorBoundaryContext';
import useLocalize from '~/hooks/useLocalize';

function ApiErrorWatcher() {
  const { error, setError } = useApiErrorBoundary();
  const localize = useLocalize();

  if (!error) {
    return null;
  }

  return (
    <Alert
      role="alert"
      aria-live="assertive"
      variant="error"
      icon={false}
      elevation="raised"
      size="roomy"
      className="fixed bottom-4 right-4 z-50 max-w-md"
    >
      <div className="flex items-start gap-4">
        <span className="min-w-0 flex-1">{localize('com_ui_error')}</span>
        <button
          type="button"
          aria-label={localize('com_ui_close')}
          className="text-text-secondary shrink-0 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={() => setError((current) => (current === error ? undefined : current))}
        >
          ×
        </button>
      </div>
    </Alert>
  );
}

export default ApiErrorWatcher;
