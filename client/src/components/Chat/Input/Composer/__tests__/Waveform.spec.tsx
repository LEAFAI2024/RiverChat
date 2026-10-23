import { act, render } from '@testing-library/react';
import { captureStream } from '~/hooks/Input/__tests__/captureStream';
import Waveform from '../Waveform';

describe('recording waveform', () => {
  it('draws nothing before analysis is ready and resets the loop for a new stream', () => {
    const width = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
    const raf = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    const cancel = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const original = Object.getOwnPropertyDescriptor(window, 'AudioContext');
    const resume = () => new Promise<void>(() => undefined);
    const close = jest.fn(async () => undefined);
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: jest.fn(() => ({ state: 'suspended', resume, close })),
    });
    try {
      const { container, rerender, unmount } = render(<Waveform active stream={captureStream()} />);
      const canvas = container.querySelector('canvas');
      if (!canvas) throw new Error('Canvas missing');
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas context missing');
      const fill = jest.spyOn(context, 'fill');
      const clear = jest.spyOn(context, 'clearRect');
      const draw = raf.mock.calls.at(-1)?.[0];
      if (!draw) throw new Error('Animation was not scheduled');
      act(() => draw(performance.now() + 10));
      expect(clear).toHaveBeenCalled();
      expect(fill).not.toHaveBeenCalled();
      const previousCancels = cancel.mock.calls.length;
      rerender(<Waveform active stream={captureStream()} />);
      expect(cancel.mock.calls.length).toBeGreaterThan(previousCancels);
      expect(close).toHaveBeenCalledTimes(1);
      unmount();
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      width.mockRestore();
      height.mockRestore();
      raf.mockRestore();
      cancel.mockRestore();
      if (original) Object.defineProperty(window, 'AudioContext', original);
      else Reflect.deleteProperty(window, 'AudioContext');
    }
  });
});
