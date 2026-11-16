import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BrowserViewerPanel } from './Panel';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const viewerUrl = 'http://127.0.0.1:8325/viewer';

function renderPanel(createdAt: number | null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BrowserViewerPanel
        conversationId="conversation-1"
        createdAt={createdAt}
        onClose={jest.fn()}
      />
    </QueryClientProvider>,
  );
}

describe('BrowserViewerPanel', () => {
  beforeEach(() => {
    jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({ viewerUrl });
    jest.spyOn(dataService, 'exchangeBrowserViewer').mockResolvedValue({
      viewerToken: 'a'.repeat(43),
      sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      accessMode: 'read_only',
    });
  });

  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it('keeps the chat-side panel present before an AI browser session exists', async () => {
    renderPanel(null);

    expect(await screen.findByTestId('browser-viewer-panel')).toBeInTheDocument();
    expect(await screen.findByText('com_ui_browser_viewer_idle')).toBeInTheDocument();
    expect(screen.queryByTestId('browser-viewer-frame')).not.toBeInTheDocument();
  });

  it('embeds the configured Viewer in the chat panel instead of opening a browser tab', async () => {
    const open = jest.spyOn(window, 'open');
    renderPanel(1_800_000_000_000);

    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    expect(frame).toHaveAttribute('src', viewerUrl);
    expect(open).not.toHaveBeenCalled();
    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
    });
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('does not exchange Viewer access for a message from the wrong origin or frame', async () => {
    renderPanel(1_800_000_000_000);
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://attacker.example',
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: window,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
    });

    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();
    expect(screen.getByTestId('browser-viewer-frame')).toBeInTheDocument();
  });
});
