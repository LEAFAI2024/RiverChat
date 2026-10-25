import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Alert, Button } from '@librechat/client';
import useLocalize from '~/hooks/useLocalize';

/** A failed initial read has no editor draft or submitted mutation to discard. */
export default function WorkReadNotice({
  message,
  onClose,
  onRetry,
}: {
  message: string;
  onClose: () => void;
  onRetry: () => void;
}) {
  const localize = useLocalize();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const timer = window.setTimeout(() => close.current(), 10_000);
    return () => window.clearTimeout(timer);
  }, []);

  return createPortal(
    <div className="fixed inset-x-4 top-4 z-[1000] sm:left-auto sm:w-96">
      <Alert variant="error">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p>{message}</p>
            <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
              {localize('com_ui_leaf_retry')}
            </Button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={localize('com_ui_close')}
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </Alert>
    </div>,
    document.body,
  );
}
