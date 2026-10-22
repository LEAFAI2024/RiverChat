import { StrictMode } from 'react';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RecordProps } from './Record';
import translation from '~/locales/en/translation.json';
import Record from './Record';

jest.unmock('react-i18next');
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
}));

const messages = {
  com_ui_use_micrphone_whatsapp_record: 'Record voice message',
  com_ui_use_micrphone_whatsapp_recording: 'Recording voice message…',
  com_ui_stop_whatsapp_record: 'Stop recording',
  com_ui_preview_whatsapp_record: 'Voice recording preview',
  com_ui_confirm_whatsapp_record: 'Use recording',
  com_ui_leaf_operation_failed_whatsapp_record: 'Voice recording failed. Cancel or try again.',
};
const i18n = i18next.createInstance();
const nativeDescriptors = {
  recorder: Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder'),
  devices: Object.getOwnPropertyDescriptor(navigator, 'mediaDevices'),
  create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
};
const urls = new Map<string, Blob>();
const getUserMedia = jest.fn<Promise<MediaStream>, [MediaStreamConstraints]>();
let supported: string[];
let actualMime: string | undefined;
let constructionError: Error | undefined;
let startError: Error | undefined;
let stopError: Error | undefined;
let serial = 0;

class NativeRecorder {
  static instances: NativeRecorder[] = [];
  static isTypeSupported = jest.fn((mime: string) => supported.includes(mime));
  state: RecordingState = 'inactive';
  mimeType: string;
  ondataavailable: ((event: Pick<BlobEvent, 'data'>) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start = jest.fn(() => {
    if (startError) throw startError;
    this.state = 'recording';
  });

  stop = jest.fn(() => {
    if (stopError) throw stopError;
    this.state = 'inactive';
  });

  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {
    if (constructionError) throw constructionError;
    if (!options.mimeType) throw new Error('TEST_MIME_REQUIRED');
    this.mimeType = actualMime ?? options.mimeType;
    NativeRecorder.instances.push(this);
  }

  complete(chunks = [new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType })]) {
    chunks.forEach((data) => this.ondataavailable?.({ data }));
    this.state = 'inactive';
    this.onstop?.();
  }
}

function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

function stream() {
  const track = { stop: jest.fn<void, []>() };
  const second = { stop: jest.fn<void, []>() };
  const tracks = [
    { stop: () => track.stop() } as MediaStreamTrack,
    { stop: () => second.stop() } as MediaStreamTrack,
  ];
  // Only the nondeterministic capture boundary is simulated; tracks expose the consumed native API.
  const media = { getTracks: () => tracks } as MediaStream;
  return { media, track, second };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function mount(initial: Partial<RecordProps> = {}) {
  const onConfirm = jest.fn<void | Promise<void>, [File]>();
  let props: RecordProps = { ownerKey: 'user/session/account/chat-A', onConfirm, ...initial };
  const tree = () => (
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <Record {...props} />
      </I18nextProvider>
    </StrictMode>
  );
  const view = render(tree());
  return {
    ...view,
    onConfirm,
    change: (next: Partial<RecordProps>) => {
      props = { ...props, ...next };
      view.rerender(tree());
    },
  };
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation: { ...translation, ...messages } } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  supported = ['audio/ogg;codecs=opus'];
  actualMime = undefined;
  constructionError = undefined;
  startError = undefined;
  stopError = undefined;
  NativeRecorder.instances = [];
  serial = 0;
  getUserMedia.mockReset();
  getUserMedia.mockRejectedValue(new Error('UNEXPECTED_MIC_REQUEST'));
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: NativeRecorder });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn((blob: Blob) => {
      const url = `blob:record-test-${++serial}`;
      urls.set(url, blob);
      return url;
    }),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: jest.fn((url: string) => urls.delete(url)),
  });
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('UNEXPECTED_PLAY'));
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  if (urls.size) throw new Error(`RECORD_URL_LEAK:${urls.size}`);
});

afterAll(() => {
  restore(globalThis, 'MediaRecorder', nativeDescriptors.recorder);
  restore(navigator, 'mediaDevices', nativeDescriptors.devices);
  restore(URL, 'createObjectURL', nativeDescriptors.create);
  restore(URL, 'revokeObjectURL', nativeDescriptors.revoke);
});

async function begin() {
  const capture = stream();
  getUserMedia.mockResolvedValueOnce(capture.media);
  await userEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  const recorder = NativeRecorder.instances[NativeRecorder.instances.length - 1];
  expect(recorder.start).toHaveBeenCalledTimes(1);
  return { ...capture, recorder };
}

async function preview() {
  const capture = await begin();
  await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
  act(() => capture.recorder.complete());
  return { ...capture, audio: screen.getByLabelText('Voice recording preview') };
}

test('mount and ordinary rerenders never request a mic or auto-confirm', () => {
  const view = mount();
  view.change({ disabled: false });
  const button = screen.getByRole('button', { name: 'Record voice message' });
  expect(button).toHaveAttribute('type', 'button');
  expect(button).toHaveClass('h-8', 'w-8', 'hover:bg-surface-hover');
  expect(button).toHaveAttribute('aria-label', 'Record voice message');
  expect(button.textContent).toBe('');
  expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(view.onConfirm).not.toHaveBeenCalled();
});

test('record then stop previews local bytes; only confirm passes the File and cleans preview', async () => {
  const view = mount();
  const capture = await preview();
  expect(capture.recorder.stop).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Use recording' })).toHaveClass(
    'h-theme-button-xs',
    'text-xs',
  );
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass(
    'h-theme-button-xs',
    'text-xs',
  );
  expect(capture.track.stop).toHaveBeenCalled();
  expect(capture.second.stop).toHaveBeenCalled();
  const audio = capture.audio;
  expect(audio).toHaveClass('h-8', 'w-64', 'max-w-full');
  expect(audio).toHaveAttribute('controls');
  expect(audio).toHaveAttribute('preload', 'none');
  expect(audio).not.toHaveAttribute('autoplay');
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(view.onConfirm).not.toHaveBeenCalled();
  const file = urls.get(audio.getAttribute('src')!);
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(view.onConfirm).toHaveBeenCalledTimes(1);
  expect(view.onConfirm.mock.calls[0][0]).toBe(file);
  expect(file).toBeInstanceOf(File);
  expect(file?.type).toBe('audio/ogg;codecs=opus');
  expect(file?.size).toBe(3);
  expect(view.onConfirm.mock.calls[0][0].name).toMatch(/^voice-\d+\.ogg$/);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(audio).not.toHaveAttribute('src');
  expect(urls.size).toBe(0);
});

test.each([
  ['audio/ogg;codecs=opus', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/webm', 'webm'],
])('selects supported %s and retains actual MIME and extension %s', async (mime, extension) => {
  supported = [mime];
  const view = mount();
  const { recorder, audio } = await preview();
  expect(recorder.options.mimeType).toBe(mime);
  const file = urls.get(audio.getAttribute('src')!);
  expect(file?.type).toBe(mime);
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(view.onConfirm.mock.calls[0][0].name).toMatch(new RegExp(`\\.${extension}$`));
});

test('uses recorder-reported format rather than guessing file MIME from the requested format', async () => {
  actualMime = 'audio/mp4';
  const view = mount();
  await preview();
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(view.onConfirm.mock.calls[0][0].type).toBe('audio/mp4');
  expect(view.onConfirm.mock.calls[0][0].name).toMatch(/\.m4a$/);
});

test.each(['recorder', 'mediaDevices', 'mime', 'owner'])(
  'unsupported %s fails before opening the mic',
  async (missing) => {
    if (missing === 'recorder') Reflect.deleteProperty(globalThis, 'MediaRecorder');
    if (missing === 'mediaDevices') Reflect.deleteProperty(navigator, 'mediaDevices');
    if (missing === 'mime') supported = [];
    const view = mount({ ownerKey: missing === 'owner' ? '' : 'owner-A' });
    await userEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Voice recording failed');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(view.onConfirm).not.toHaveBeenCalled();
  },
);

test('permission rejection is visible and an explicit retry can record', async () => {
  getUserMedia.mockRejectedValueOnce(new DOMException('Mic denied', 'NotAllowedError'));
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    messages.com_ui_leaf_operation_failed_whatsapp_record,
  );
  expect(screen.queryByText(/Mic denied|NotAllowedError/)).not.toBeInTheDocument();
  expect(view.onConfirm).not.toHaveBeenCalled();
  await begin();
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['constructor', 'start', 'mime-invalid'])(
  '%s failure stops every acquired track and forbids confirm',
  async (failure) => {
    const capture = stream();
    getUserMedia.mockResolvedValueOnce(capture.media);
    if (failure === 'constructor') constructionError = new Error('CONSTRUCTOR_FAILED');
    if (failure === 'start') startError = new Error('START_FAILED');
    if (failure === 'mime-invalid') actualMime = '';
    const view = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(capture.track.stop).toHaveBeenCalled();
    expect(capture.second.stop).toHaveBeenCalled();
    expect(view.onConfirm).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  },
);

test.each(['empty', 'native-error', 'unexpected-stop', 'stop-error', 'url-error'])(
  '%s recording failure cannot create a successful File callback',
  async (failure) => {
    const view = mount();
    const capture = await begin();
    if (failure === 'native-error') act(() => capture.recorder.onerror?.());
    else if (failure === 'unexpected-stop') act(() => capture.recorder.complete());
    else {
      if (failure === 'stop-error') stopError = new Error('STOP_FAILED');
      if (failure === 'url-error')
        jest.spyOn(URL, 'createObjectURL').mockImplementationOnce(() => {
          throw new Error('URL_FAILED');
        });
      await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
      if (failure !== 'stop-error')
        act(() => capture.recorder.complete(failure === 'empty' ? [] : undefined));
    }
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(capture.track.stop).toHaveBeenCalled();
    expect(capture.second.stop).toHaveBeenCalled();
    expect(view.onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Voice recording preview')).toBeNull();
  },
);

test.each(
  ['cancel', 'unmount', 'owner', 'disabled'].flatMap((retirement) =>
    ['resolve', 'reject'].map((completion) => ({ retirement, completion })),
  ),
)(
  '$retirement during pending capture fences late $completion',
  async ({ retirement, completion }) => {
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    const view = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    if (retirement === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    if (retirement === 'unmount') view.unmount();
    if (retirement === 'owner') {
      view.change({ ownerKey: 'owner-B' });
      view.change({ ownerKey: 'user/session/account/chat-A' });
    }
    if (retirement === 'disabled') view.change({ disabled: true });
    const capture = stream();
    await act(async () => {
      if (completion === 'resolve') pending.resolve(capture.media);
      else pending.reject(new Error('RETIRED_MIC_ERROR'));
    });
    expect(capture.track.stop).toHaveBeenCalledTimes(completion === 'resolve' ? 1 : 0);
    expect(capture.second.stop).toHaveBeenCalledTimes(completion === 'resolve' ? 1 : 0);
    expect(NativeRecorder.instances).toHaveLength(0);
    expect(view.onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test('late capture after cancel cannot replace a newer active recording', async () => {
  const pending = deferred<MediaStream>();
  getUserMedia.mockReturnValueOnce(pending.promise);
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  const fresh = await begin();
  const stale = stream();
  await act(async () => pending.resolve(stale.media));
  expect(stale.track.stop).toHaveBeenCalledTimes(1);
  expect(stale.second.stop).toHaveBeenCalledTimes(1);
  expect(fresh.track.stop).not.toHaveBeenCalled();
  expect(fresh.recorder.state).toBe('recording');
  expect(view.onConfirm).not.toHaveBeenCalled();
});

test.each(['cancel', 'unmount', 'owner', 'disabled'])(
  '%s while recording stops tracks, detaches handlers and ignores late native events',
  async (retirement) => {
    const view = mount();
    const capture = await begin();
    const lateData = capture.recorder.ondataavailable;
    const lateStop = capture.recorder.onstop;
    const lateError = capture.recorder.onerror;
    if (retirement === 'cancel')
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    if (retirement === 'unmount') view.unmount();
    if (retirement === 'owner') view.change({ ownerKey: 'owner-B' });
    if (retirement === 'disabled') view.change({ disabled: true });
    expect(capture.recorder.stop).toHaveBeenCalledTimes(1);
    expect(capture.track.stop).toHaveBeenCalled();
    expect(capture.second.stop).toHaveBeenCalled();
    expect(capture.recorder.onstop).toBeNull();
    expect(capture.recorder.ondataavailable).toBeNull();
    expect(capture.recorder.onerror).toBeNull();
    act(() => {
      lateData?.({ data: new Blob(['late']) });
      lateStop?.();
      lateError?.();
    });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(view.onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test.each(['cancel', 'unmount', 'owner', 'disabled'])(
  '%s releases preview URL and native playback without confirming',
  async (retirement) => {
    const view = mount();
    const { audio } = await preview();
    const url = audio.getAttribute('src');
    if (retirement === 'cancel')
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    if (retirement === 'unmount') view.unmount();
    if (retirement === 'owner') view.change({ ownerKey: 'owner-B' });
    if (retirement === 'disabled') view.change({ disabled: true });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
    expect(audio).not.toHaveAttribute('src');
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
    expect(view.onConfirm).not.toHaveBeenCalled();
  },
);

test('disabled never requests capture', async () => {
  mount({ disabled: true });
  await userEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
  expect(getUserMedia).not.toHaveBeenCalled();
});

test('double record, stop and confirm clicks cannot duplicate native capture or the callback', async () => {
  const view = mount();
  const capture = stream();
  getUserMedia.mockResolvedValueOnce(capture.media);
  const record = screen.getByRole('button', { name: 'Record voice message' });
  await act(async () => {
    fireEvent.click(record);
    fireEvent.click(record);
  });
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  const recorder = NativeRecorder.instances[0];
  const stop = screen.getByRole('button', { name: 'Stop recording' });
  fireEvent.click(stop);
  fireEvent.click(stop);
  expect(recorder.stop).toHaveBeenCalledTimes(1);
  act(() => recorder.complete());
  const pending = deferred<void>();
  view.onConfirm.mockReturnValueOnce(pending.promise);
  const confirm = screen.getByRole('button', { name: 'Use recording' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(view.onConfirm).toHaveBeenCalledTimes(1);
  expect(confirm).toBeDisabled();
  await act(async () => pending.resolve());
});

test('callback rejection stays a visible failure with the same local File available for retry', async () => {
  const view = mount();
  await preview();
  view.onConfirm.mockRejectedValueOnce(new Error('CONFIRM_FAILED'));
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    messages.com_ui_leaf_operation_failed_whatsapp_record,
  );
  expect(screen.queryByText('CONFIRM_FAILED')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Voice recording preview')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(view.onConfirm).toHaveBeenCalledTimes(2);
  expect(view.onConfirm.mock.calls[1][0]).toBe(view.onConfirm.mock.calls[0][0]);
});

test.each(['resolve', 'reject'])(
  'late confirm %s cannot change a new owner or its recording',
  async (completion) => {
    const view = mount();
    await preview();
    const pending = deferred<void>();
    view.onConfirm.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Use recording' }));
    view.change({ ownerKey: 'owner-B' });
    const fresh = await begin();
    await act(async () => {
      if (completion === 'resolve') pending.resolve();
      else pending.reject(new Error('RETIRED_CONFIRM_ERROR'));
    });
    expect(fresh.recorder.state).toBe('recording');
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.onConfirm).toHaveBeenCalledTimes(1);
  },
);

test('preview decode error fails closed and releases bytes', async () => {
  const view = mount();
  const { audio } = await preview();
  fireEvent.error(audio);
  expect(screen.getByRole('alert')).toHaveTextContent(
    messages.com_ui_leaf_operation_failed_whatsapp_record,
  );
  expect(screen.queryByText('WHATSAPP_RECORD_PREVIEW_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use recording' })).toBeNull();
  expect(view.onConfirm).not.toHaveBeenCalled();
  expect(urls.size).toBe(0);
});

test('cancel reports a native stop failure while still closing every track', async () => {
  const view = mount();
  const capture = await begin();
  stopError = new Error('NATIVE_STOP_FAILED');
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    messages.com_ui_leaf_operation_failed_whatsapp_record,
  );
  expect(screen.queryByText('WHATSAPP_RECORD_CLEANUP_FAILED')).not.toBeInTheDocument();
  expect(capture.track.stop).toHaveBeenCalled();
  expect(capture.second.stop).toHaveBeenCalled();
  expect(capture.recorder.onstop).toBeNull();
  expect(view.onConfirm).not.toHaveBeenCalled();
});

test('unmount reports native cleanup failure without leaking acquired tracks', async () => {
  const view = mount();
  const capture = await begin();
  stopError = new Error('NATIVE_STOP_FAILED');
  const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  view.unmount();
  expect(report).toHaveBeenCalledWith('WHATSAPP_RECORD_CLEANUP_FAILED');
  expect(capture.track.stop).toHaveBeenCalled();
  expect(capture.second.stop).toHaveBeenCalled();
  expect(view.onConfirm).not.toHaveBeenCalled();
});

test('preview error for a different resource cannot discard the verified recording', async () => {
  const view = mount();
  const { audio } = await preview();
  const url = audio.getAttribute('src')!;
  audio.setAttribute('src', 'blob:retired-preview');
  fireEvent.error(audio);
  expect(screen.queryByRole('alert')).toBeNull();
  audio.setAttribute('src', url);
  await userEvent.click(screen.getByRole('button', { name: 'Use recording' }));
  expect(view.onConfirm).toHaveBeenCalledTimes(1);
});

test.each(['cancel', 'disabled', 'unmount'])(
  '%s during confirm fences late rejection',
  async (retirement) => {
    const view = mount();
    await preview();
    const pending = deferred<void>();
    view.onConfirm.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Use recording' }));
    if (retirement === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    if (retirement === 'disabled') view.change({ disabled: true });
    if (retirement === 'unmount') view.unmount();
    await act(async () => pending.reject(new Error('RETIRED_CONFIRM_ERROR')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.onConfirm).toHaveBeenCalledTimes(1);
    expect(urls.size).toBe(0);
  },
);
