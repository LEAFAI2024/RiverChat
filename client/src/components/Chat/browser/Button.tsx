import { useEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { Button, useToastContext } from '@librechat/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { activeGenerationCreatedAtByConvoId } from '@librechat/chat/react';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import { openBrowserViewer } from './viewer';
import { useLocalize } from '~/hooks';

export function BrowserViewerButton({ conversationId }: { conversationId: string }) {
  const createdAt = useAtomValue(activeGenerationCreatedAtByConvoId(conversationId));
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const pending = useRef<AbortController>();
  const config = useQuery({
    queryKey: [QueryKeys.browserViewer],
    queryFn: ({ signal }) => dataService.getBrowserViewerConfig(signal),
    enabled: createdAt != null,
    retry: false,
  });
  const exchange = useMutation({
    mutationKey: [MutationKeys.browserViewer],
    mutationFn: ({ signal, epoch }: { signal: AbortSignal; epoch: number }) =>
      dataService.exchangeBrowserViewer(
        { streamId: conversationId, expectedCreatedAt: epoch },
        signal,
      ),
  });
  useEffect(() => () => pending.current?.abort(), [conversationId, createdAt]);
  if (createdAt == null || !config.data?.viewerUrl) return null;
  const launch = () => {
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const viewerUrl = config.data.viewerUrl;
    void openBrowserViewer({
      viewerUrl,
      trustedViewerOrigin: new URL(viewerUrl).origin,
      signal: controller.signal,
      getAccess: (signal) => exchange.mutateAsync({ signal, epoch: createdAt }),
    }).catch(() => {
      if (!controller.signal.aborted)
        showToast({ message: localize('com_ui_browser_viewer_error'), status: 'error' });
    });
  };
  return (
    <Button type="button" variant="outline" disabled={exchange.isLoading} onClick={launch}>
      {localize('com_ui_browser_viewer_open')}
    </Button>
  );
}
