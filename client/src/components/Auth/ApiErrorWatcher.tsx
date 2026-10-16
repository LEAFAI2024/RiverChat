import { Alert, Button } from '@librechat/client';
import { useApiErrorBoundary } from '~/hooks/ApiErrorBoundaryContext';
import useLocalize from '~/hooks/useLocalize';

const ApiErrorWatcher = () => {
  const { error, setError } = useApiErrorBoundary();
  const localize = useLocalize();
  if (error === undefined) return null;

  return (
    <Alert variant="error" role="alert" aria-live="polite">
      {localize('com_ui_error')}
      <Button
        variant="outline"
        onClick={() => setError((current) => (current === error ? undefined : current))}
      >
        {localize('com_ui_close')}
      </Button>
    </Alert>
  );
};

export default ApiErrorWatcher;
