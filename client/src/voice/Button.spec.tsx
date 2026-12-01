import { act, render, screen } from '@testing-library/react';
import type { VoiceControls } from './controls';
import { createVoiceAudioLevelChannel } from './audioLevel';
import translations from '~/locales/en/translation.json';
import { useNaturalVoice } from './Provider';
import NaturalVoiceButton from './Button';

jest.mock('./Provider', () => ({ useNaturalVoice: jest.fn() }));

const mockUseNaturalVoice = jest.mocked(useNaturalVoice);
const voiceControls: VoiceControls = {
  enabled: true,
  retryAvailable: false,
  listening: false,
  active: true,
  available: true,
  busy: false,
  status: 'Connecting',
  toggle: jest.fn(),
  toggleConversation: jest.fn(),
  setNativeBusy: jest.fn(),
};

it('blinks red while connecting and becomes steady green only when ready to listen', () => {
  mockUseNaturalVoice.mockReturnValue(voiceControls);
  const view = render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_end });
  expect(button).toHaveAttribute('title', 'Connecting');
  expect(button).toHaveClass('bg-status-error-strong', 'motion-safe:animate-pulse');
  expect(button).not.toHaveClass('bg-transparent', 'bg-status-success-strong');
  expect(button.querySelectorAll('[data-testid="natural-voice-waveform"] span')).toHaveLength(5);

  mockUseNaturalVoice.mockReturnValue({ ...voiceControls, listening: true, status: 'Listening' });
  view.rerender(<NaturalVoiceButton conversationId="ordinary-room" />);
  expect(button).toHaveAttribute('title', 'Listening');
  expect(button).toHaveClass('bg-status-success-strong');
  expect(button).not.toHaveClass(
    'motion-safe:animate-pulse',
    'bg-status-error-strong',
    'bg-transparent',
  );
  expect(button.querySelector('[data-testid="natural-voice-waveform"]')).toHaveClass(
    'text-text-on-status',
  );
});

it('keeps the button neutral before a call starts', () => {
  mockUseNaturalVoice.mockReturnValue({
    ...voiceControls,
    enabled: false,
    active: false,
    listening: false,
  });
  render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_start });
  expect(button).toBeEnabled();
  expect(button.querySelector('[data-testid="natural-voice-waveform"]')).not.toBeInTheDocument();
  expect(button.querySelector('svg')).toBeInTheDocument();
});

it('shows a disabled start control with its safe reason when voice context is unavailable', () => {
  mockUseNaturalVoice.mockReturnValue({
    ...voiceControls,
    active: false,
    available: false,
    unavailableReason: 'com_ui_voice_requires_group',
  });
  render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_start });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute('title', translations.com_ui_voice_requires_group);
});

it('offers a reconnect action only for the conversation that failed', () => {
  mockUseNaturalVoice.mockReturnValue({
    ...voiceControls,
    enabled: false,
    active: false,
    retryAvailable: true,
    status: 'Voice failed.',
  });
  render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_reconnect });
  expect(button).toHaveAttribute('title', 'Voice failed.');
  expect(button).toBeEnabled();
});

it('preserves the original TTS test-room button', () => {
  mockUseNaturalVoice.mockReturnValue({ ...voiceControls, listening: true });
  render(<NaturalVoiceButton conversationId="3373aae9-67b0-49d8-b88f-4ef86a3cbc48" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_end });
  expect(button).not.toHaveClass('bg-status-success-strong', 'bg-status-error-strong');
  expect(button.querySelector('svg')).not.toBeInTheDocument();
  expect(button.querySelector('[data-testid="natural-voice-waveform"]')).toHaveClass(
    'text-status-success',
    'motion-safe:animate-pulse',
  );
  expect(button.querySelectorAll('.motion-safe\\:animate-bounce')).toHaveLength(5);
});

it('keeps the audio-level waveform inside the status button', () => {
  const meter = createVoiceAudioLevelChannel();
  mockUseNaturalVoice.mockReturnValue(voiceControls);
  render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_end });
  const waveform = screen.getByTestId('natural-voice-waveform');
  expect(button).toContainElement(waveform);
  expect(waveform).toHaveClass('size-5', 'text-text-on-status');
  expect(waveform.querySelectorAll('span')).toHaveLength(5);
  const quietHeights = Array.from(waveform.querySelectorAll('span')).map(
    (bar) => (bar as HTMLElement).style.height,
  );
  act(() => meter.report(0.75));
  expect(
    Array.from(waveform.querySelectorAll('span')).map((bar) => (bar as HTMLElement).style.height),
  ).not.toEqual(quietHeights);
  act(() => meter.dispose());
});
