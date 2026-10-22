import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@librechat/client';
import useLocalize from '~/hooks/useLocalize';

/** A non-modal chat-side surface that keeps the message composer interactive. */
export default function InteractionPanel({
  title,
  target,
  children,
  onClose,
  dirty = false,
}: {
  title: string;
  target: string;
  children: ReactNode;
  onClose: () => void;
  dirty?: boolean;
}) {
  const localize = useLocalize();
  const titleId = 'chat-interaction-panel-title';
  const [composerClearance, setComposerClearance] = useState(160);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    const composerBand = document.querySelector('[data-chat-composer-band="0"]');
    if (!composerBand) return;
    const updatePosition = () => {
      const { top } = composerBand.getBoundingClientRect();
      setComposerClearance(Math.max(0, window.innerHeight - top + 12));
    };
    updatePosition();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updatePosition);
    observer?.observe(composerBand);
    window.addEventListener('resize', updatePosition);
    window.visualViewport?.addEventListener('resize', updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.visualViewport?.removeEventListener('resize', updatePosition);
    };
  }, []);

  const panel = (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      style={{
        bottom: composerClearance,
        maxHeight: `max(0px, calc(100dvh - ${composerClearance + 16}px))`,
      }}
      className="bg-surface-dialog border-border-medium fixed right-4 z-[1000] flex w-[min(34rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border shadow-xl"
    >
      <header className="border-border-medium flex shrink-0 items-start justify-between gap-4 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-text-primary truncate font-semibold">
            {title}
          </h2>
          <p className="text-text-secondary truncate text-sm">{target}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={localize('com_ui_close')}
          onClick={() => (dirty ? setConfirmDiscard(true) : onClose())}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 overflow-y-auto p-4">
        {confirmDiscard && dirty && (
          <div role="alert" className="border-border-medium mb-4 rounded-md border p-3">
            <p className="text-text-primary text-sm">
              {localize('com_ui_leaf_work_editor_unsaved_message')}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirmDiscard(false)}>
                {localize('com_ui_leaf_work_editor_continue')}
              </Button>
              <Button variant="submit" onClick={onClose}>
                {localize('com_ui_leaf_work_editor_discard')}
              </Button>
            </div>
          </div>
        )}
        {children}
      </div>
    </section>
  );
  return typeof document === 'undefined' ? panel : createPortal(panel, document.body);
}
