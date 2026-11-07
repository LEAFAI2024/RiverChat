import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { setTokenHeader } from 'librechat-data-provider';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { openWhatsAppHttp } from '~/data-provider/Leaf/whatsappUpload.fixture';
import translation from '~/locales/en/translation.json';
import Conversation, { Composer } from './Conversation';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const userId = 'qc-composer-owner';
const accountId = 'qc-personal/a';
const chatId = 'qc-room/a@g.us';
const originalAuthorization = axios.defaults.headers.common.Authorization;
let fixture: Awaited<ReturnType<typeof openWhatsAppHttp>>;

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(async () => {
  beginLeafSession(userId);
  setTokenHeader('qc.composer.jwt');
  fixture = await openWhatsAppHttp((call, response) => {
    if (call.method !== 'GET') {
      response.statusCode = 500;
      response.end(JSON.stringify({ error_code: 'QC_UNEXPECTED_WRITE' }));
      return;
    }
    if (call.path === '/api/auth/leaf/whatsapp/features') {
      response.end(JSON.stringify({ connections: true, manualSend: true, dailySummary: false }));
      return;
    }
    const root = '/api/auth/leaf/whatsapp/accounts/qc-personal%2Fa';
    if (call.path === `${root}/connection`) {
      response.end(
        JSON.stringify({
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        }),
      );
      return;
    }
    if (call.path.startsWith(`${root}/chats/qc-room%2Fa%40g.us/messages`)) {
      response.end(JSON.stringify({ items: [], nextCursor: null }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error_code: 'QC_UNEXPECTED_READ' }));
  });
});

afterEach(async () => {
  cleanup();
  lockActiveLeafSession();
  await fixture.close();
  if (originalAuthorization === undefined) delete axios.defaults.headers.common.Authorization;
  else axios.defaults.headers.common.Authorization = originalAuthorization;
  jest.restoreAllMocks();
});

function mount(children: ReactNode) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <fixture.wrapper>{children}</fixture.wrapper>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

async function ready() {
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add or search' })).toBeEnabled());
  return input;
}

test('WhatsApp Composer opens rear-camera capture and accepts the captured image', async () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalToBlob = HTMLCanvasElement.prototype.toBlob;
  const stop = jest.fn();
  const getUserMedia = jest.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  HTMLCanvasElement.prototype.getContext = jest
    .fn()
    .mockReturnValue({ drawImage: jest.fn() }) as never;
  HTMLCanvasElement.prototype.toBlob = function (callback) {
    callback(new Blob(['captured photo'], { type: 'image/jpeg' }));
  };
  try {
    mount(
      <Composer
        userId={userId}
        accountId={accountId}
        chatId={chatId}
        openSettings={() => undefined}
      />,
    );
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Add or search' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Take a photo' }));
    const video = await screen.findByLabelText('Camera preview');
    await waitFor(() =>
      expect(getUserMedia).toHaveBeenCalledWith({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      }),
    );
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 480 },
      readyState: { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA },
    });
    fireEvent.loadedData(video);
    fireEvent.click(screen.getByRole('button', { name: 'Capture photo' }));
    expect(await screen.findByText(/^photo-.*\.jpg$/)).toBeInTheDocument();
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(fixture.calls.every((call) => call.method === 'GET')).toBe(true);
  } finally {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toBlob = originalToBlob;
  }
});

test.each(['direct Composer', 'Conversation footer'])(
  '%s clears PRIVATE_PREVIOUS_SESSION_DRAFT and the local file on a same-user new session without sending',
  async (kind) => {
    mount(
      kind === 'direct Composer' ? (
        <Composer
          userId={userId}
          accountId={accountId}
          chatId={chatId}
          openSettings={() => undefined}
        />
      ) : (
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'QC source group',
            lastMessageAt: '2026-10-07T10:00:00Z',
            mode: null,
          }}
          back={() => undefined}
        />
      ),
    );
    const previousInput = await ready();
    fireEvent.change(previousInput, { target: { value: 'PRIVATE_PREVIOUS_SESSION_DRAFT' } });
    const picker = screen.getByLabelText('Attach file', { selector: 'input[type="file"]' });
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, {
      target: { files: [new File(['PRIVATE_PREVIOUS_SESSION_FILE'], 'private-session.txt')] },
    });
    expect(previousInput).toHaveValue('PRIVATE_PREVIOUS_SESSION_DRAFT');
    expect(await screen.findByText('private-session.txt')).toBeInTheDocument();
    expect(fixture.calls.every((call) => call.method === 'GET')).toBe(true);
    const previousSession = captureLeafSession(userId);
    act(() => beginLeafSession(userId));
    expect(captureLeafSession(userId).generation).toBeGreaterThan(previousSession.generation);
    const currentInput = await ready();
    await waitFor(() => expect(currentInput).toHaveValue(''));
    expect(screen.queryByText('private-session.txt')).not.toBeInTheDocument();
    if (kind === 'direct Composer') expect(currentInput).toBe(previousInput);
    else expect(previousInput).not.toBeInTheDocument();
    fireEvent.change(currentInput, { target: { value: 'CURRENT_SESSION_DRAFT' } });
    expect(currentInput).toHaveValue('CURRENT_SESSION_DRAFT');
    expect(fixture.calls.length).toBeGreaterThan(0);
    expect(fixture.calls.every((call) => call.method === 'GET')).toBe(true);
  },
);

test('Conversation read marker and Composer have distinct sibling keys through a same-user session transition', async () => {
  const errors = jest.spyOn(console, 'error');
  mount(
    <Conversation
      userId={userId}
      accountId={accountId}
      chat={{
        id: chatId,
        title: 'QC source group',
        lastMessageAt: '2026-10-07T10:00:00Z',
        mode: null,
      }}
      back={() => undefined}
    />,
  );
  await ready();
  act(() => beginLeafSession(userId));
  await ready();
  expect(
    errors.mock.calls.filter((args) =>
      args.some((value) => typeof value === 'string' && value.includes('same key')),
    ),
  ).toEqual([]);
  expect(fixture.calls.every((call) => call.method === 'GET')).toBe(true);
});
