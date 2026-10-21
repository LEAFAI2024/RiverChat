import { act, render, screen } from '@testing-library/react';
import type { VoiceControls } from './controls';
import NaturalVoiceButton, { NaturalVoiceWaveform } from './Button';
import { createVoiceAudioLevelChannel } from './audioLevel';
import translations from '~/locales/en/translation.json';
import { useNaturalVoice } from './Provider';

jest.mock('./Provider', () => ({ useNaturalVoice: jest.fn() }));

const mockUseNaturalVoice = jest.mocked(useNaturalVoice);
const voiceControls: VoiceControls = {
  enabled: true,
  listening: false,
  active: true,
  available: true,
  busy: false,
  status: 'Connecting',
  toggle: jest.fn(),
  toggleConversation: jest.fn(),
  setNativeBusy: jest.fn(),
};

it('keeps the action button on its semantic variant while the waveform shows call state', () => {
  mockUseNaturalVoice.mockReturnValue(voiceControls);
  const view = render(<NaturalVoiceButton conversationId="ordinary-room" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_end });
  expect(button).toHaveAttribute('title', 'Connecting');
  expect(button).not.toHaveClass(
    'bg-status-error-strong',
    'bg-status-success-strong',
    'motion-safe:animate-pulse',
  );

  mockUseNaturalVoice.mockReturnValue({ ...voiceControls, listening: true, status: 'Listening' });
  view.rerender(<NaturalVoiceButton conversationId="ordinary-room" />);
  expect(button).toHaveAttribute('title', 'Listening');
  expect(button).not.toHaveClass(
    'bg-status-error-strong',
    'bg-status-success-strong',
    'motion-safe:animate-pulse',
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
});

it('does not show a start control when role or group access is unavailable', () => {
  mockUseNaturalVoice.mockReturnValue({
    ...voiceControls,
    active: false,
    available: false,
  });
  render(<NaturalVoiceButton conversationId="ordinary-room" />);
  expect(screen.queryByRole('button', { name: translations.com_ui_voice_start })).toBeNull();
});

it('preserves the original TTS test-room button', () => {
  mockUseNaturalVoice.mockReturnValue({ ...voiceControls, listening: true });
  render(<NaturalVoiceButton conversationId="3373aae9-67b0-49d8-b88f-4ef86a3cbc48" />);
  const button = screen.getByRole('button', { name: translations.com_ui_voice_end });
  expect(button).not.toHaveClass('bg-status-success-strong', 'bg-status-error-strong');
  expect(button.querySelector('svg')).toHaveClass('motion-safe:animate-pulse');
});

it('blinks red while connecting, then stays green without blinking', () => {
  const meter = createVoiceAudioLevelChannel();
  const { rerender } = render(<NaturalVoiceWaveform active={false} listening={false} />);
  expect(screen.queryByTestId('natural-voice-waveform')).not.toBeInTheDocument();

  rerender(<NaturalVoiceWaveform active listening={false} />);
  const waveform = screen.getByTestId('natural-voice-waveform');
  expect(waveform).toHaveClass('text-status-error', 'motion-safe:animate-pulse', 'h-5', 'w-10');
  expect(waveform.querySelectorAll('span')).toHaveLength(5);
  expect(waveform.querySelector('.motion-safe\\:animate-bounce')).not.toBeInTheDocument();
  const quietHeights = Array.from(waveform.querySelectorAll('span')).map(
    (bar) => (bar as HTMLElement).style.height,
  );

  rerender(<NaturalVoiceWaveform active listening />);
  expect(waveform).toHaveClass('text-status-success');
  expect(waveform).not.toHaveClass('motion-safe:animate-pulse');
  expect(waveform.querySelector('.motion-safe\\:animate-bounce')).not.toBeInTheDocument();
  act(() => meter.report(0.75));
  expect(
    Array.from(waveform.querySelectorAll('span')).map((bar) => (bar as HTMLElement).style.height),
  ).not.toEqual(quietHeights);
  act(() => meter.dispose());
});

it('preserves the original TTS test-room waveform', () => {
  const conversationId = '3373aae9-67b0-49d8-b88f-4ef86a3cbc48';
  const { rerender } = render(
    <NaturalVoiceWaveform active listening={false} conversationId={conversationId} />,
  );
  const waveform = screen.getByTestId('natural-voice-waveform');
  expect(waveform).toHaveClass('text-status-info');
  rerender(<NaturalVoiceWaveform active listening conversationId={conversationId} />);
  expect(waveform.querySelectorAll('.motion-safe\\:animate-bounce')).toHaveLength(5);
});
