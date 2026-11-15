import { useId, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X } from 'lucide-react';
import { Button, DialogLayer, usePopoverZIndex } from '@librechat/client';
import type { ReactNode } from 'react';
import { InteractionTabs, useInteractionSurface } from './InteractionHost';
import useLocalize from '~/hooks/useLocalize';

/** A non-modal chat-side surface that keeps the message composer interactive. */
export default function InteractionPanel({
  title,
  target,
  children,
  onClose,
  dirty = false,
  onAskAI,
  surfaceKey,
  activateOnMount = true,
  showSingleTab = false,
  compact = false,
}: {
  title: string;
  target: string;
  children: ReactNode;
  onClose: () => void;
  dirty?: boolean;
  onAskAI?: () => void;
  surfaceKey?: string;
  activateOnMount?: boolean;
  showSingleTab?: boolean;
  compact?: boolean;
}) {
  const localize = useLocalize();
  const zIndex = usePopoverZIndex();
  const instanceId = useId();
  const surface = useInteractionSurface({
    surfaceKey: surfaceKey ?? instanceId,
    label: `${title} · ${target}`,
    dirty,
    activateOnMount,
  });
  const titleId = `chat-interaction-panel-title-${instanceId}`;
  const targetId = `chat-interaction-panel-target-${instanceId}`;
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
      aria-describedby={targetId}
      data-chat-interaction-panel="true"
      hidden={!surface.visible}
      aria-hidden={!surface.visible}
      style={{
        zIndex,
        bottom: composerClearance,
        maxHeight: `max(0px, calc(100dvh - ${composerClearance + 16}px))`,
      }}
      className={`bg-surface-dialog text-text-primary border-border-medium fixed right-4 ${compact ? 'w-[min(30rem,calc(100vw-2rem))]' : 'w-[min(42rem,calc(100vw-2rem))]'} flex-col overflow-hidden rounded-xl border shadow-lg ${surface.visible ? 'flex' : 'hidden'}`}
    >
      <InteractionTabs surface={surface} showSingle={showSingleTab} />
      <header className="border-border-medium flex shrink-0 items-start justify-between gap-4 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-text-primary truncate font-semibold">
            {title}
          </h2>
          <p id={targetId} className="text-text-secondary truncate text-sm">
            {target}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onAskAI && (
            <Button type="button" variant="outline" size="sm" onClick={onAskAI}>
              <Sparkles aria-hidden="true" className="size-4" />
              {localize('com_ui_leaf_work_ask_ai')}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={localize('com_ui_close')}
            onClick={() => (dirty ? setConfirmDiscard(true) : onClose())}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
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
  // Register this non-modal surface with the shared layering system so child
  // selects and popovers portal above it without trapping the chat composer.
  const layer = <DialogLayer>{panel}</DialogLayer>;
  return typeof document === 'undefined' ? layer : createPortal(layer, document.body);
}
