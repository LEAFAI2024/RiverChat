import React from 'react';
import { render, screen } from '@testing-library/react';
import type { Dictation } from '~/hooks/Input/useDictation';
import Capture from '../Capture';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

function take(overrides: Partial<Dictation> = {}): Dictation {
  return {
    active: false,
    starting: false,
    restarting: false,
    transcribing: false,
    startDisabled: false,
    elapsed: 0,
    captureStream: null,
    start: jest.fn(),
    onComposerEdit: jest.fn(),
    cancel: jest.fn(),
    stopToComposer: jest.fn(),
    stopAndSend: jest.fn(),
    ...overrides,
  };
}

describe('native capture feedback', () => {
  it('shows a visible recording status even when browser recognition exposes no audio stream', () => {
    const { container } = render(<Capture dictation={take({ active: true })} />);
    const status = screen.getByRole('status');
    expect(status).toBeVisible();
    expect(status).toHaveTextContent('com_ui_listening');
    expect(status).not.toHaveClass('sr-only');
    expect(container.querySelector('canvas')).toBeNull();
  });

  it.each([
    [{ starting: true }, 'com_ui_microphone_requesting'],
    [{ active: true, restarting: true }, 'com_ui_microphone_reconnecting'],
    [{ transcribing: true }, 'com_ui_transcribing'],
  ])('reports the actual capture phase %p', (state, expected) => {
    render(<Capture dictation={take(state)} />);
    expect(screen.getByRole('status')).toHaveTextContent(expected);
  });

  it('keeps recognition text in the composer, not in the capture status row', () => {
    const { container } = render(<Capture dictation={take({ active: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_listening');
    expect(container.querySelector('p')).toBeNull();
  });
});
