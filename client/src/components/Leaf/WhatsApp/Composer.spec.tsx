import { useState } from 'react';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { createHash, webcrypto } from 'node:crypto';
import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ServerResponse } from 'node:http';
import type { ReactNode } from 'react';
import type { WhatsAppSendRequest } from '../../../../../packages/data-provider/src/whatsappSend';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import type { HttpCall } from '~/data-provider/Leaf/whatsappUpload.fixture';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { openWhatsAppHttp } from '~/data-provider/Leaf/whatsappUpload.fixture';
import Conversation, { Composer, Message } from './Conversation';
import translation from '~/locales/en/translation.json';
import ForwardDialog from './Forward';

const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const userId = 'composer-test-owner';
const accountId = 'personal/a';
const chatId = 'room/a@g.us';
const aliceId = '60111111111@s.whatsapp.net';
const adminId = '60222222222@lid';
const source: WhatsAppMessage = {
  id: 'source/a',
  chatId,
  senderId: aliceId,
  senderName: 'Source Alice',
  timestamp: '2026-10-07T00:00:00Z',
  fromMe: false,
  text: 'Original source message',
};
const group = {
  id: chatId,
  updatedAt: source.timestamp,
  source: 'local_wacli_store',
  participants: [
    { id: aliceId, name: 'Source Alice', role: 'member' },
    { id: adminId, role: 'admin' },
  ],
};
const i18n = i18next.createInstance();
let fixture: Awaited<ReturnType<typeof openWhatsAppHttp>>;
let onWrite: (call: HttpCall, response: ServerResponse) => void;
let groupFailure = false;
const sendInputs: WhatsAppSendRequest[] = [];
const uploadResult = (filename: string, byteLength: number, mimeType = 'text/plain') => ({
  uploadId: 'staged/a',
  chatId,
  filename,
  mimeType,
  byteLength,
  sha256: 'a'.repeat(64),
  expiresAt: '2099-01-01T00:00:00Z',
});
const sendLedgerPrefix = `leaf:whatsapp:send-ledger:v1:${[userId, accountId, chatId]
  .map(encodeURIComponent)
  .join(':')}`;

function clearSendLedger(): void {
  for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(sendLedgerPrefix)) window.localStorage.removeItem(key);
  }
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(async () => {
  mockShowToast.mockClear();
  clearSendLedger();
  beginLeafSession(userId);
  groupFailure = false;
  sendInputs.length = 0;
  onWrite = (_call, response) => {
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  fixture = await openWhatsAppHttp((call, response) => {
    if (call.method === 'POST') {
      if (call.path.split('?')[0].endsWith('/send'))
        sendInputs.push(JSON.parse(call.body) as WhatsAppSendRequest);
      onWrite(call, response);
      return;
    }
    if (call.path.endsWith('/features')) {
      response.end(JSON.stringify({ connections: true, manualSend: true, dailySummary: false }));
      return;
    }
    if (call.path.endsWith('/connection')) {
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
    if (call.path.includes('/forward-preview?')) {
      response.end(
        JSON.stringify({ accountId, message: source, previewFingerprint: 'a'.repeat(64) }),
      );
      return;
    }
    if (call.path.endsWith('/group')) {
      if (groupFailure) response.statusCode = 503;
      response.end(JSON.stringify(groupFailure ? {} : group));
      return;
    }
    if (call.path.includes('/sends/')) {
      const input = sendInputs[sendInputs.length - 1];
      response.end(
        JSON.stringify({
          accountId,
          chatId,
          clientRequestId: input.clientRequestId,
          status: 'uncertain',
        }),
      );
      return;
    }
    if (call.path.endsWith('/messages/source%2Fa')) {
      response.end(JSON.stringify(source));
      return;
    }
    if (call.path.endsWith('/messages') || call.path.includes('/messages?')) {
      response.end(JSON.stringify({ items: [source], nextCursor: null }));
      return;
    }
    if (call.path.includes('/chats?') || call.path.endsWith('/chats')) {
      response.end(
        JSON.stringify({
          items: [
            {
              id: chatId,
              title: 'Actual captured group',
              lastMessageAt: source.timestamp,
              mode: 'off',
            },
          ],
          nextCursor: null,
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end('{}');
  });
});
afterEach(async () => {
  cleanup();
  lockActiveLeafSession();
  await fixture.close();
});
function mount(
  children: ReactNode = (
    <Composer
      userId={userId}
      accountId={accountId}
      chatId={chatId}
      openSettings={() => undefined}
    />
  ),
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <fixture.wrapper>{children}</fixture.wrapper>
      </MemoryRouter>
    </I18nextProvider>
  );
  return render(children, { wrapper });
}
async function ready() {
  const input = screen.getByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add or search' })).toBeEnabled());
  return input;
}

async function expectToast(message: string) {
  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ message })),
  );
}
function replyComposer() {
  function Harness() {
    const [reply, setReply] = useState<WhatsAppMessage>();
    return (
      <>
        <Message message={source} onReply={setReply} />
        <Composer
          userId={userId}
          accountId={accountId}
          chatId={chatId}
          openSettings={() => undefined}
          reply={reply}
          cancelReply={() => setReply(undefined)}
        />
      </>
    );
  }
  return <Harness />;
}
function writes() {
  return fixture.calls.filter((call) => call.method === 'POST');
}

test('camera photo stays local until Send, then uploads and sends once', async () => {
  const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const getContext = HTMLCanvasElement.prototype.getContext;
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  const stop = jest.fn();
  const bytes = 'synthetic-camera-photo';
  let capturedFilename = '';
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: jest.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) },
  });
  HTMLCanvasElement.prototype.getContext = jest
    .fn()
    .mockReturnValue({ drawImage: jest.fn() }) as never;
  HTMLCanvasElement.prototype.toBlob = (callback) =>
    callback(new Blob([bytes], { type: 'image/jpeg' }));
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      response.end(JSON.stringify(uploadResult(capturedFilename, bytes.length, 'image/jpeg')));
      return;
    }
    response.end(
      JSON.stringify({
        accountId,
        chatId,
        clientRequestId: sendInputs[0].clientRequestId,
        status: 'sent',
        providerMessageId: 'synthetic-camera-send',
        acknowledgedAt: source.timestamp,
        providerHistory: 'failed',
      }),
    );
  };
  try {
    mount();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Add or search' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Take a photo' }));
    const video = await screen.findByLabelText('Camera preview');
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 480 },
      readyState: { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA },
    });
    fireEvent.loadedData(video);
    fireEvent.click(screen.getByRole('button', { name: 'Capture photo' }));
    capturedFilename = (await screen.findByText(/^photo-.*\.jpg$/)).textContent!;
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendInputs).toHaveLength(1));
    expect(writes().map((call) => call.path.split('?')[0].split('/').pop())).toEqual([
      'uploads',
      'send',
    ]);
    expect(writes()[0].body).toContain(bytes);
    expect(writes()[0].body).toContain(capturedFilename);
    expect(sendInputs[0]).toMatchObject({ chatId, attachment: { uploadId: 'staged/a' } });
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    if (devices) Object.defineProperty(navigator, 'mediaDevices', devices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    HTMLCanvasElement.prototype.getContext = getContext;
    HTMLCanvasElement.prototype.toBlob = toBlob;
  }
});

test('forward selects an actual recipient and only explicit confirmation sends the exact source; uncertainty cannot be resent', async () => {
  mount(
    <ForwardDialog userId={userId} accountId={accountId} source={source} close={() => undefined} />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Actual captured group' }));
  const confirm = screen.getByRole('button', { name: 'Confirm forward' });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(writes()).toEqual([]);
  fireEvent.click(confirm);
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0]).toMatchObject({
    chatId,
    text: '',
    forward: {
      chatId: source.chatId,
      messageId: source.id,
      confirmed: true,
      previewFingerprint: 'a'.repeat(64),
    },
  });
  expect(
    await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact),
  ).toBeInTheDocument();
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(sendInputs).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
  expect(sendInputs).toHaveLength(1);
});

test('native recording stays local through preview and confirmation; explicit Send stages voice and retains it on uncertainty', async () => {
  const pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const nativeRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  const nativeDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const nativeCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const nativeRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const stopTrack = jest.fn();
  const capture = jest.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
  const recorders: CaptureRecorder[] = [];
  class CaptureRecorder {
    static isTypeSupported(mime: string) {
      return mime === 'audio/ogg;codecs=opus';
    }

    mimeType = 'audio/ogg;codecs=opus';
    state: RecordingState = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;

    constructor() {
      recorders.push(this);
    }

    start() {
      this.state = 'recording';
    }

    stop() {
      this.state = 'inactive';
    }

    complete() {
      this.ondataavailable?.({
        data: new Blob(['original native bytes'], { type: this.mimeType }),
      });
      this.onstop?.();
    }
  }
  const restore = (target: object, key: string, descriptor?: PropertyDescriptor) => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  };
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    value: CaptureRecorder,
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: capture },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: () => 'blob:recording-preview',
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  try {
    mount();
    await ready();
    expect(capture).not.toHaveBeenCalled();
    const recordButton = screen.getByRole('button', { name: 'Record voice message' });
    await waitFor(() => expect(recordButton).toBeEnabled());
    fireEvent.click(recordButton);
    await waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));
    expect(recorders).toHaveLength(1);
    act(() => recorders[0].complete());
    expect(stopTrack).toHaveBeenCalled();
    expect(screen.getByLabelText('Voice recording preview')).toBeInTheDocument();
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Use recording' }));
    await waitFor(() =>
      expect(screen.queryByLabelText('Voice recording preview')).not.toBeInTheDocument(),
    );
    expect(writes()).toEqual([]);
    const filename = screen.getByText(/^voice-.*\.ogg$/).textContent!;
    onWrite = (call, response) => {
      if (call.path.endsWith('/uploads')) {
        response.end(
          JSON.stringify(
            uploadResult(filename, Buffer.byteLength('original native bytes'), 'audio/ogg'),
          ),
        );
        return;
      }
      response.statusCode = 503;
      response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
    };
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendInputs).toHaveLength(1));
    expect(sendInputs[0]).toMatchObject({
      text: '',
      attachment: { uploadId: 'staged/a', voice: true },
    });
    await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
    expect(
      mockShowToast.mock.calls.some(
        ([notice]) => notice.message === translation.com_ui_whatsapp_send_pending,
      ),
    ).toBe(false);
    expect(screen.getByText(filename)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(writes().map((call) => call.path.split('?')[0].split('/').pop())).toEqual([
      'uploads',
      'send',
    ]);
  } finally {
    cleanup();
    restore(globalThis, 'MediaRecorder', nativeRecorder);
    restore(navigator, 'mediaDevices', nativeDevices);
    restore(URL, 'createObjectURL', nativeCreate);
    restore(URL, 'revokeObjectURL', nativeRevoke);
    pause.mockRestore();
    load.mockRestore();
  }
});

test('source Reply creates compact cancellable quote; actual group members are selected/removed and included in explicit send', async () => {
  mount(replyComposer());
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }));
  expect(screen.queryByRole('button', { name: 'Cancel reply' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  fireEvent.change(input, { target: { value: 'Reply with selected member' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  fireEvent.click(await screen.findByRole('button', { name: '@Source Alice' }));
  fireEvent.click(screen.getByRole('button', { name: `@${adminId}` }));
  expect(input).toHaveValue('Reply with selected member @60111111111 @60222222222');
  fireEvent.click(screen.getByRole('button', { name: `Remove mention ${adminId}` }));
  expect(input).toHaveValue('Reply with selected member @60111111111');
  expect(writes()).toEqual([]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0]).toMatchObject({
    text: 'Reply with selected member @60111111111',
    replyTo: { messageId: source.id, senderId: source.senderId },
    mentions: [aliceId],
  });
  const visible = new Set(
    Array.from(
      sendInputs[0].text.matchAll(/(?:^|[^\p{L}\p{N}_@])@(\d+)(?![\p{L}\p{N}_])/gu),
      (match) => match[1],
    ),
  );
  expect(sendInputs[0].mentions?.every((jid) => visible.has(jid.split('@')[0]))).toBe(true);
  expect(sendInputs[0].text).not.toContain('@Source Alice');
  await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
  expect(input).toHaveValue('Reply with selected member @60111111111');
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: `Remove mention ${aliceId}` })).toBeInTheDocument();
});

test('member deselection removes only the inserted token after surrounding edits and sends no metadata', async () => {
  mount();
  const input = await ready();
  fireEvent.change(input, { target: { value: 'Keep this draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  fireEvent.click(await screen.findByRole('button', { name: '@Source Alice' }));
  fireEvent.change(input, { target: { value: 'Prefix Keep this draft @60111111111' } });
  fireEvent.change(input, { target: { value: 'Prefix Keep this draft @60111111111 suffix' } });
  fireEvent.click(screen.getByRole('button', { name: '@Source Alice' }));
  expect(input).toHaveValue('Prefix Keep this draft suffix');
  expect(
    screen.queryByRole('button', { name: `Remove mention ${aliceId}` }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0].text).toBe('Prefix Keep this draft suffix');
  expect(sendInputs[0].mentions).toBeUndefined();
});

test('selecting a member with an existing handwritten token does not duplicate or delete user text', async () => {
  mount();
  const input = await ready();
  fireEvent.change(input, { target: { value: 'Handwritten @60111111111 message' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  fireEvent.click(await screen.findByRole('button', { name: '@Source Alice' }));
  expect(input).toHaveValue('Handwritten @60111111111 message');
  fireEvent.click(screen.getByRole('button', { name: `Remove mention ${aliceId}` }));
  expect(input).toHaveValue('Handwritten @60111111111 message');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0].mentions).toBeUndefined();
  expect(sendInputs[0].text).toBe('Handwritten @60111111111 message');
});

test('editing away a selected numeric token drops its metadata without deleting the edited draft', async () => {
  mount();
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  fireEvent.click(await screen.findByRole('button', { name: '@Source Alice' }));
  fireEvent.change(input, { target: { value: 'Edited @601111111110' } });
  expect(
    screen.queryByRole('button', { name: `Remove mention ${aliceId}` }),
  ).not.toBeInTheDocument();
  expect(input).toHaveValue('Edited @601111111110');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0].mentions).toBeUndefined();
  expect(sendInputs[0].text).toBe('Edited @601111111110');
});

test('picker, drop and pasted image are local only with filename/image preview and remove', async () => {
  mount();
  const input = await ready();
  const form = input.closest('form')!;
  const file = new File(['local contents'], 'picked.txt', { type: 'text/plain' });
  fireEvent.change(screen.getByLabelText('Attach file', { selector: 'input' }), {
    target: { files: [file] },
  });
  expect(screen.getByText('picked.txt')).toBeInTheDocument();
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
  fireEvent.drop(form, { dataTransfer: { files: [file] } });
  expect(screen.getByText('picked.txt')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
  const image = new File(['image bytes'], 'pasted.png', { type: 'image/png' });
  fireEvent.paste(input, { clipboardData: { files: [image] } });
  expect(await screen.findByRole('img', { name: 'pasted.png' })).toHaveAttribute(
    'src',
    expect.stringContaining('data:image/png;base64,'),
  );
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Record voice message' })).toBeEnabled();
});

test.each([
  [
    'photo.png',
    'image/png',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=',
  ],
  [
    'photo.jpg',
    'image/jpeg',
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxAQEBAQDxAQDQ8NDQ0NDQ8NDQ0PFQ8NFREWFhURFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMsNygtLisBCgoKDg0OGxAQGi0lHyUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIAAEAAQMBIgACEQEDEQH/xAAXAAEAAwAAAAAAAAAAAAAAAAAABAUG/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABYBAQEBAAAAAAAAAAAAAAAAAAIDBP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ4AH//Z',
  ],
])(
  'manual send uploads and sends %s using its receipt and MIME',
  async (filename, mimeType, base64) => {
    const file = new File([Buffer.from(base64, 'base64')], filename, { type: mimeType });
    onWrite = (call, response) => {
      if (call.path.endsWith('/uploads')) {
        response.end(JSON.stringify(uploadResult(file.name, file.size, file.type)));
        return;
      }
      response.end(
        JSON.stringify({
          accountId,
          chatId,
          clientRequestId: sendInputs[0].clientRequestId,
          status: 'sent',
          providerMessageId: `provider-${filename}`,
          acknowledgedAt: source.timestamp,
          providerHistory: 'stored',
        }),
      );
    };
    mount();
    const input = await ready();
    fireEvent.change(screen.getByLabelText('Attach file', { selector: 'input' }), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendInputs).toHaveLength(1));
    const [uploadCall, sendCall] = writes();
    expect(uploadCall.path).toBe(
      `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/uploads`,
    );
    expect(uploadCall.body).toContain(`Content-Type: ${mimeType}`);
    expect(uploadCall.body).toContain('name="chatId"');
    expect(uploadCall.body).toContain(chatId);
    expect(uploadCall.body).toContain('name="filenameUTF8"');
    expect(uploadCall.body).toContain(JSON.stringify(filename));
    expect(sendCall.path.split('?')[0]).toBe(
      `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/send`,
    );
    expect(sendInputs[0]).toMatchObject({
      chatId,
      text: '',
      attachment: { uploadId: 'staged/a' },
    });
    expect(screen.getByLabelText('Attach file', { selector: 'input' })).toBeInTheDocument();
    expect(input).toHaveValue('');
  },
);

test('expired staged image receipt is replaced before a new send', async () => {
  let receipts = 0;
  const file = new File(['image bytes'], 'photo.png', { type: 'image/png' });
  const realNow = Date.now;
  let now = realNow();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      const receipt = uploadResult(file.name, file.size, file.type);
      response.end(
        JSON.stringify({
          ...receipt,
          uploadId: `staged/${++receipts}`,
          expiresAt: new Date(now + (receipts === 1 ? 60_000 : 3_600_000)).toISOString(),
        }),
      );
      return;
    }
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  try {
    mount();
    const input = await ready();
    fireEvent.change(input, { target: { value: 'Original caption' } });
    fireEvent.drop(input.closest('form')!, { dataTransfer: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
    now += 120_000;
    fireEvent.change(input, { target: { value: 'Updated caption' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendInputs).toHaveLength(2));
    expect(receipts).toBe(2);
    expect(sendInputs[1]).toMatchObject({
      text: 'Updated caption',
      attachment: { uploadId: 'staged/2' },
    });
  } finally {
    jest.restoreAllMocks();
  }
});

test('explicit Send stages one file, permits empty caption, and preserves file/quote on uncertain send with no text-only resend', async () => {
  const file = new File(['local contents'], 'only.txt', { type: 'text/plain' });
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      response.end(JSON.stringify(uploadResult(file.name, file.size)));
      return;
    }
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  mount(replyComposer());
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  fireEvent.drop(input.closest('form')!, { dataTransfer: { files: [file] } });
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
  expect(writes().map((call) => call.path.split('?')[0].split('/').pop())).toEqual([
    'uploads',
    'send',
  ]);
  expect(sendInputs[0]).toMatchObject({
    text: '',
    attachment: { uploadId: 'staged/a' },
    replyTo: { messageId: source.id },
  });
  expect(screen.getByText('only.txt')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(writes()).toHaveLength(2);
});

test('failed upload preserves draft, local file and reply and never calls send', async () => {
  mount(replyComposer());
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  fireEvent.change(input, { target: { value: 'Kept draft' } });
  fireEvent.drop(input.closest('form')!, {
    dataTransfer: { files: [new File(['bytes'], 'kept.txt')] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await expectToast(translation.com_ui_whatsapp_upload_failed);
  expect(input).toHaveValue('Kept draft');
  expect(screen.getByText('kept.txt')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument();
  expect(sendInputs).toEqual([]);
  expect(writes()).toHaveLength(1);
});

test('retries a DWG upload after a transient failure and sends the exact receipt once', async () => {
  const file = new File(['AC1015\0synthetic DWG bytes'], 'floor-plan.dwg', {
    type: 'application/vnd.autodesk.dwg',
  });
  let uploadAttempts = 0;
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      uploadAttempts += 1;
      if (uploadAttempts === 1) {
        response.statusCode = 503;
        response.end(JSON.stringify({ error_code: 'UPLOAD_TEMPORARY_FAILURE' }));
        return;
      }
      response.end(
        JSON.stringify(uploadResult(file.name, file.size, 'application/vnd.autodesk.dwg')),
      );
      return;
    }
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  mount();
  const input = await ready();
  fireEvent.change(input, { target: { value: 'Floor plan' } });
  fireEvent.change(screen.getByLabelText('Attach file', { selector: 'input' }), {
    target: { files: [file] },
  });

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await expectToast(translation.com_ui_whatsapp_upload_failed);
  expect(input).toHaveValue('Floor plan');
  expect(screen.getByText(file.name)).toBeInTheDocument();
  expect(uploadAttempts).toBe(1);
  expect(sendInputs).toEqual([]);

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => {
    expect(uploadAttempts).toBe(2);
    expect(sendInputs).toHaveLength(1);
  });
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_uncertain_compact),
  ).not.toBeInTheDocument();
  expect(sendInputs[0]).toMatchObject({
    text: 'Floor plan',
    attachment: { uploadId: 'staged/a' },
  });
  expect(writes().filter((call) => call.path.split('?')[0].endsWith('/send'))).toHaveLength(1);
});

test('an unconfirmed photo can be removed and a new text sent with the normal button', async () => {
  const file = new File(['photo bytes'], 'photo.png', { type: 'image/png' });
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      response.end(JSON.stringify(uploadResult(file.name, file.size, file.type)));
      return;
    }
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  mount();
  const input = await ready();
  fireEvent.drop(input.closest('form')!, { dataTransfer: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await expectToast(translation.com_ui_whatsapp_send_uncertain_compact);
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /remove attachment/i }));
  expect(screen.queryByText('photo.png')).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'Text after photo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(2));
  expect(sendInputs[1]).toMatchObject({ text: 'Text after photo' });
  expect(sendInputs[1].attachment).toBeUndefined();
  expect(screen.queryByRole('button', { name: 'Send new message' })).not.toBeInTheDocument();
});

test('an uncertain attachment cannot be resent by selecting identical bytes again', async () => {
  let receipts = 0;
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      const bytes = call.body.match(
        /name="file"; filename="payload"\r\nContent-Type: [^\r\n]+\r\n\r\n([\s\S]*?)\r\n--/,
      )![1];
      const filename = JSON.parse(call.body.match(/name="filenameUTF8"\r\n\r\n([^\r\n]+)/)![1]);
      response.end(
        JSON.stringify({
          ...uploadResult(filename, Buffer.byteLength(bytes)),
          uploadId: `staged/${++receipts}`,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        }),
      );
      return;
    }
    response.statusCode = 503;
    response.end(JSON.stringify({ error_code: 'ACK_UNKNOWN' }));
  };
  mount();
  const input = await ready();
  const form = input.closest('form')!;
  fireEvent.drop(form, {
    dataTransfer: { files: [new File(['same bytes'], 'first.txt', { type: 'text/plain' })] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Remove attachment' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
  fireEvent.drop(form, {
    dataTransfer: { files: [new File(['same bytes'], 'renamed.txt', { type: 'text/plain' })] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(receipts).toBe(2));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Remove attachment' })).toBeEnabled(),
  );
  expect(sendInputs).toHaveLength(1);
  expect(screen.getByText('renamed.txt')).toBeInTheDocument();
});

test.each(['remove', 'chat', 'logout'])(
  'pending upload after %s cannot dispatch and cancel never autosends',
  async (change) => {
    let response: ServerResponse | undefined;
    const file = new File(['bytes'], 'cancel.txt');
    onWrite = (_call, value) => {
      response = value;
    };
    const view = mount();
    const input = await ready();
    fireEvent.change(input, { target: { value: 'Kept text' } });
    fireEvent.drop(input.closest('form')!, { dataTransfer: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(response).toBeDefined());
    if (change === 'remove')
      fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
    if (change === 'chat')
      view.rerender(
        <Composer
          userId={userId}
          accountId={accountId}
          chatId="other"
          openSettings={() => undefined}
        />,
      );
    if (change === 'logout') act(() => lockActiveLeafSession());
    await act(async () => {
      response!.end(JSON.stringify(uploadResult(file.name, file.size)));
    });
    await waitFor(() =>
      expect(screen.queryByText('Uploading attachment…')).not.toBeInTheDocument(),
    );
    expect(sendInputs).toEqual([]);
    expect(writes()).toHaveLength(1);
    expect(input).toHaveValue(change === 'remove' ? 'Kept text' : '');
  },
);

test('missing group source cannot invent mention choices or trigger writes', async () => {
  groupFailure = true;
  mount();
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  const panel = screen.getByRole('group', { name: 'Mention members' });
  expect(await within(panel).findByRole('alert')).toHaveTextContent('Member list unavailable');
  expect(within(panel).queryByRole('button', { name: '@Source Alice' })).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

test('Enter in member search does not submit the message; it can be sent separately', async () => {
  mount();
  const input = await ready();
  fireEvent.change(input, { target: { value: 'Draft while selecting members' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  await screen.findByRole('button', { name: '@Source Alice' });
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Search captured members' }),
    'Source{enter}',
  );
  expect(writes()).toEqual([]);
  expect(input).toHaveValue('Draft while selecting members');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendInputs).toHaveLength(1));
});

test('microphone is the right-side action until content switches it to Send; Enter requests submission', async () => {
  mount();
  const input = await ready();
  const record = screen.getByRole('button', { name: 'Record voice message' });
  const form = input.closest('form')!;
  const requestSubmit = jest.spyOn(form, 'requestSubmit').mockImplementation(() => {
    fireEvent.submit(form);
  });

  expect(input.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();

  fireEvent.change(input, { target: { value: 'Keyboard message' } });
  expect(record).not.toBeInTheDocument();
  const send = screen.getByRole('button', { name: 'Send' });
  expect(input.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  expect(fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', shiftKey: true })).toBe(true);
  expect(requestSubmit).not.toHaveBeenCalled();
  expect(sendInputs).toHaveLength(0);
  expect(input).toHaveValue('Keyboard message');

  expect(fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })).toBe(false);
  expect(requestSubmit).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(sendInputs).toHaveLength(1));
  expect(sendInputs[0]).toMatchObject({ chatId, text: 'Keyboard message' });
  expect(input).toHaveValue('Keyboard message');
});

test('Conversation source reply is wired to composer without navigating to quoted history', async () => {
  mount(
    <Conversation
      userId={userId}
      accountId={accountId}
      chat={{ id: chatId, title: 'Source group', lastMessageAt: source.timestamp, mode: null }}
      back={() => undefined}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toEqual([]);
});

test('header search result opens the exact original QuotePreview', async () => {
  mount(
    <Conversation
      userId={userId}
      accountId={accountId}
      chat={{ id: chatId, title: 'Source group', lastMessageAt: source.timestamp, mode: null }}
      back={() => undefined}
    />,
  );
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Search messages & attachments' }));
  fireEvent.click(await screen.findByRole('button', { name: /Open original message/ }));
  expect(await screen.findByText(translation.com_ui_whatsapp_quote_preview)).toBeInTheDocument();
  await waitFor(() =>
    expect(fixture.calls.some((call) => call.path.endsWith('/messages/source%2Fa'))).toBe(true),
  );
  expect(writes()).toEqual([]);
});

test('attachment plus mentions fails closed before upload and retains each control for explicit removal', async () => {
  mount();
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Mention members' }));
  fireEvent.click(await screen.findByRole('button', { name: '@Source Alice' }));
  fireEvent.drop(input.closest('form')!, {
    dataTransfer: { files: [new File(['bytes'], 'with-mention.txt')] },
  });
  await expectToast(translation.com_ui_whatsapp_attachment_mentions_unsupported);
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(writes()).toEqual([]);
  expect(screen.getByRole('button', { name: `Remove mention ${aliceId}` })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Remove attachment' })).toBeEnabled();
});

test('acknowledgement clears only the exact file, text and quote draft; no synthetic sent state', async () => {
  const file = new File(['local bytes'], 'ack.txt', { type: 'text/plain' });
  onWrite = (call, response) => {
    if (call.path.endsWith('/uploads')) {
      response.end(JSON.stringify(uploadResult(file.name, file.size)));
      return;
    }
    const input = sendInputs[sendInputs.length - 1];
    response.end(
      JSON.stringify({
        accountId,
        chatId,
        clientRequestId: input.clientRequestId,
        status: 'sent',
        providerMessageId: 'provider-test-ack',
        acknowledgedAt: source.timestamp,
        providerHistory: 'failed',
      }),
    );
  };
  mount(replyComposer());
  const input = await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  fireEvent.change(input, { target: { value: 'caption' } });
  fireEvent.drop(input.closest('form')!, { dataTransfer: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  expect(mockShowToast).not.toHaveBeenCalled();
  await waitFor(() => expect(input).toHaveValue(''));
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_history_failed),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(input).toHaveValue('');
  expect(screen.queryByText(file.name)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cancel reply' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(2);
});
