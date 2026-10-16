import { useState } from 'react';
import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Button, Dialog, DialogContent, DialogTitle } from '@librechat/client';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { QuotePreview } from './Conversation';
import Media from './Media';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('~/hooks', () => ({ useMediaQuery: () => false }));
jest.mock('~/components/Nav/Settings/index', () => ({ SettingsDialog: () => null }));
jest.mock('./Text', () => ({
  __esModule: true,
  hasSourceURL: jest.requireActual('./Text').hasSourceURL,
  default: () => {
    throw new Error('IMAGE_ONLY_QC_MUST_NOT_RENDER_MARKDOWN');
  },
}));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/components/Dialog'),
}));

const owner = { userId: 'quote-image-qc', accountId: 'personal-qc', chatId: '123@g.us' };
const message = {
  id: 'actual-image-source',
  chatId: owner.chatId,
  senderId: '60123@s.whatsapp.net',
  timestamp: '2026-10-07T00:00:00Z',
  fromMe: false,
  media: { type: 'image', mimeType: 'image/png' },
};
const i18n = i18next.createInstance();
const labels = {
  openQuote: 'Open source quote',
  openProbe: 'Open nested image probe',
  probeTitle: 'Source image probe',
  closeProbe: 'Close source probe',
};
const image = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
let client: QueryClient;
const savedCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const savedRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const savedObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
const savedCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:quote-image-qc'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this);
      }

      unobserve() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }

      disconnect() {}
    },
  });
  beginLeafSession(owner.userId);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith(`/messages/${message.id}`)) return { data: message };
    if (String(url).endsWith(`/messages/${message.id}/media`)) return { data: image };
    throw new Error('UNEXPECTED_QUOTE_IMAGE_READ');
  });
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('NO_WHATSAPP_SEND_ALLOWED'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  client.clear();
  jest.restoreAllMocks();
  for (const [target, key, descriptor] of [
    [URL, 'createObjectURL', savedCreate],
    [URL, 'revokeObjectURL', savedRevoke],
    [globalThis, 'IntersectionObserver', savedObserver],
    [globalThis, 'crypto', savedCrypto],
  ] as const) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
});

test('exact source image opens inside real shared quote Dialog; Escape closes only the topmost layer', async () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>{labels.openQuote}</Button>
        {open && <QuotePreview {...owner} messageId={message.id} close={() => setOpen(false)} />}
      </>
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open source quote' }));
  await screen.findByRole('dialog');
  const thumbnail = await screen.findByRole('button', {
    name: translation.com_ui_whatsapp_media_open_image,
  });
  await user.click(thumbnail);
  await waitFor(() => expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(2));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1));
  expect(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_media_open_image }),
  ).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument(),
  );
  expect(axios.post).not.toHaveBeenCalled();
});

test('locking the owner session closes quote and image Dialogs and revokes the source object URL', async () => {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <QuotePreview {...owner} messageId={message.id} close={() => undefined} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', { name: translation.com_ui_whatsapp_media_open_image }),
  );
  await waitFor(() => expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(2));
  act(() => lockActiveLeafSession());
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument(),
  );
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:quote-image-qc');
  expect(axios.post).not.toHaveBeenCalled();
});

test('actual Media nested in the same shared Dialog stack permits topmost Escape and outer keyboard interaction', async () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>{labels.openProbe}</Button>
        {open && (
          <Dialog open onOpenChange={setOpen}>
            <DialogContent aria-describedby={undefined} showCloseButton={false}>
              <DialogTitle>{labels.probeTitle}</DialogTitle>
              <Button onClick={() => setOpen(false)}>{labels.closeProbe}</Button>
              <Media {...owner} messageId={message.id} mediaType="image" />
            </DialogContent>
          </Dialog>
        )}
      </>
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open nested image probe' }));
  await user.click(
    await screen.findByRole('button', { name: translation.com_ui_whatsapp_media_open_image }),
  );
  await waitFor(() => expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(2));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1));
  await user.tab();
  expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
  await user.click(screen.getByRole('button', { name: 'Close source probe' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument(),
  );
  expect(axios.post).not.toHaveBeenCalled();
});
