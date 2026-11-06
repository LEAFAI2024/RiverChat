import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CameraCaptureDialog from '../CameraCaptureDialog';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

describe('CameraCaptureDialog', () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalToBlob = HTMLCanvasElement.prototype.toBlob;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toBlob = originalToBlob;
  });

  it('captures a JPEG and releases the camera when the dialog closes', async () => {
    const stop = jest.fn();
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
    const getUserMedia = jest.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    const drawImage = jest.fn();
    HTMLCanvasElement.prototype.getContext = jest.fn().mockReturnValue({ drawImage }) as never;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      callback(new Blob(['captured pixels'], { type: 'image/jpeg' }));
    };
    const onCapture = jest.fn();
    const onOpenChange = jest.fn();
    const { rerender } = render(
      <CameraCaptureDialog open onOpenChange={onOpenChange} onCapture={onCapture} />,
    );

    const video = await screen.findByLabelText('com_ui_camera_preview');
    await waitFor(() =>
      expect(getUserMedia).toHaveBeenCalledWith({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      }),
    );
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 480 });
    Object.defineProperty(video, 'readyState', {
      configurable: true,
      value: HTMLMediaElement.HAVE_CURRENT_DATA,
    });
    expect(screen.getByRole('button', { name: 'com_ui_camera_capture' })).toBeDisabled();
    fireEvent.loadedData(video);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_camera_capture' }));

    await waitFor(() => expect(onCapture).toHaveBeenCalledWith(expect.any(File)));
    const [photo] = onCapture.mock.calls[0] as [File];
    expect(photo.type).toBe('image/jpeg');
    expect(photo.name).toMatch(/^photo-.*\.jpg$/);
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 640, 480);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <CameraCaptureDialog open={false} onOpenChange={onOpenChange} onCapture={onCapture} />,
    );
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it('stops a late stream when the dialog closes before camera access resolves', async () => {
    let resolveCamera: ((stream: MediaStream) => void) | undefined;
    const getUserMedia = jest.fn(
      () => new Promise<MediaStream>((resolve) => (resolveCamera = resolve)),
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    const onOpenChange = jest.fn();
    const onCapture = jest.fn();
    const { rerender } = render(
      <CameraCaptureDialog open onOpenChange={onOpenChange} onCapture={onCapture} />,
    );
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    rerender(
      <CameraCaptureDialog open={false} onOpenChange={onOpenChange} onCapture={onCapture} />,
    );

    const stop = jest.fn();
    resolveCamera?.({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('recovers when camera access is granted after a denied request', async () => {
    const stream = { getTracks: () => [{ stop: jest.fn() }] } as unknown as MediaStream;
    const getUserMedia = jest
      .fn()
      .mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'))
      .mockResolvedValueOnce(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    const onCapture = jest.fn();
    render(<CameraCaptureDialog open onOpenChange={jest.fn()} onCapture={onCapture} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_camera_denied');
    const captureButton = screen.getByRole('button', { name: 'com_ui_camera_capture' });
    expect(captureButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));

    expect(await screen.findByLabelText('com_ui_camera_preview')).toHaveProperty(
      'srcObject',
      stream,
    );
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('reports unsupported browsers without requesting a stream', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    render(<CameraCaptureDialog open onOpenChange={jest.fn()} onCapture={jest.fn()} />);
    expect(await screen.findByText('com_ui_camera_unsupported')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).toBeNull();
  });

  it('shows a recoverable error when the browser cannot encode the captured photo', async () => {
    const stream = { getTracks: () => [{ stop: jest.fn() }] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: jest.fn().mockResolvedValue(stream) },
    });
    HTMLCanvasElement.prototype.getContext = jest
      .fn()
      .mockReturnValue({ drawImage: jest.fn() }) as never;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      callback(null);
    };
    render(<CameraCaptureDialog open onOpenChange={jest.fn()} onCapture={jest.fn()} />);

    const video = await screen.findByLabelText('com_ui_camera_preview');
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 480 },
      readyState: { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA },
    });
    fireEvent.loadedData(video);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_camera_capture' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_camera_capture_failed');
  });

  it('ignores an in-flight photo callback after an external close and reopen', async () => {
    const stream = { getTracks: () => [{ stop: jest.fn() }] } as unknown as MediaStream;
    let resolveSecondCamera: ((stream: MediaStream) => void) | undefined;
    const getUserMedia = jest
      .fn()
      .mockResolvedValueOnce(stream)
      .mockImplementationOnce(
        () => new Promise<MediaStream>((resolve) => (resolveSecondCamera = resolve)),
      );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    HTMLCanvasElement.prototype.getContext = jest
      .fn()
      .mockReturnValue({ drawImage: jest.fn() }) as never;
    const encodingCallbacks: Array<(blob: Blob | null) => void> = [];
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      encodingCallbacks.push(callback);
    };
    const onCapture = jest.fn();
    const onOpenChange = jest.fn();
    const props = { onOpenChange, onCapture };
    const { rerender } = render(<CameraCaptureDialog open {...props} />);

    const video = await screen.findByLabelText('com_ui_camera_preview');
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 480 },
      readyState: { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA },
    });
    fireEvent.loadedData(video);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_camera_capture' }));
    rerender(<CameraCaptureDialog open={false} {...props} />);
    rerender(<CameraCaptureDialog open {...props} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    expect(encodingCallbacks).toHaveLength(1);
    act(() => encodingCallbacks[0]?.(new Blob(['cancelled pixels'], { type: 'image/jpeg' })));

    expect(onCapture).not.toHaveBeenCalled();
    expect(resolveSecondCamera).toBeDefined();
  });
});
