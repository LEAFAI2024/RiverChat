import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { VoiceOutputCapture } from './Output';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('./diagnostics', () => ({
  logVoiceFailure: jest.fn(() => ({ error_code: 'CAPTURE_FAILED', phase: 'media' })),
}));
const stopTrack = jest.fn();
class Stream {
  getAudioTracks() {
    return [{ readyState: 'live', stop: stopTrack }];
  }
}
class Recorder {
  static isTypeSupported = jest.fn(() => true);
  static latest: Recorder;
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly stream: Stream) {
    Recorder.latest = this;
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['encoded audio']) });
    this.onstop?.();
  }
}
beforeEach(() => {
  stopTrack.mockClear();
  Recorder.isTypeSupported.mockReturnValue(true);
  Object.defineProperty(window, 'MediaStream', { configurable: true, value: Stream });
  Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: Recorder });
  URL.createObjectURL = jest.fn(() => 'blob:received-audio');
  URL.revokeObjectURL = jest.fn();
});
function audio() {
  const ref = createRef<HTMLAudioElement>();
  const element = document.createElement('audio');
  Object.defineProperty(element, 'srcObject', { value: new Stream(), configurable: true });
  Object.defineProperty(ref, 'current', { value: element });
  return ref;
}
it('observes the exact remote stream and exposes a manual download without stopping its track', () => {
  const ref = audio();
  render(<VoiceOutputCapture audio={ref} ready />);
  fireEvent.click(screen.getByRole('button'));
  expect(Recorder.latest.stream).toBe(ref.current?.srcObject);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('link')).toHaveAttribute('href', 'blob:received-audio');
  expect(stopTrack).not.toHaveBeenCalled();
});
it('ends the observer on Off without taking ownership of the remote audio track', () => {
  const ref = audio();
  const view = render(<VoiceOutputCapture audio={ref} ready />);
  fireEvent.click(screen.getByRole('button'));
  view.rerender(<VoiceOutputCapture audio={ref} ready={false} />);
  expect(Recorder.latest.state).toBe('inactive');
  expect(stopTrack).not.toHaveBeenCalled();
  expect(screen.getByRole('button')).toBeDisabled();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:received-audio');
});
it('unmount disposes only its recorder and does not publish a late result', () => {
  const view = render(<VoiceOutputCapture audio={audio()} ready />);
  fireEvent.click(screen.getByRole('button'));
  view.unmount();
  expect(Recorder.latest.state).toBe('inactive');
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(stopTrack).not.toHaveBeenCalled();
});
it('rejects an unsupported codec and retains failed capture evidence with its error', () => {
  Recorder.isTypeSupported.mockReturnValue(false);
  const view = render(<VoiceOutputCapture audio={audio()} ready />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_voice_failed');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  Recorder.isTypeSupported.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button'));
  act(() => {
    Recorder.latest.onerror?.();
    Recorder.latest.stop();
  });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_voice_failed');
  expect(screen.getByRole('link')).toHaveAttribute('href', 'blob:received-audio');
  expect(stopTrack).not.toHaveBeenCalled();
  view.unmount();
});
