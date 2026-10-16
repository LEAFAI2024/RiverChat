import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import mockTranslations from '~/locales/en/translation.json';
import NaturalVoiceOption from './Option';
import { useNaturalVoice } from './Provider';

jest.mock('./Provider', () => ({ useNaturalVoice: jest.fn() }));
const mockUseNaturalVoice = jest.mocked(useNaturalVoice);

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: keyof typeof mockTranslations) => mockTranslations[key],
}));

describe('Natural Voice Conversation preparation', () => {
  beforeEach(() => mockUseNaturalVoice.mockReturnValue(null));

  it('shows an English unavailable switch, not a ready connection', () => {
    render(<NaturalVoiceOption />);
    const control = screen.getByRole('switch', { name: 'Natural Voice Conversation' });
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(mockTranslations.com_ui_natural_voice_unavailable)).toBeVisible();
    expect(screen.getByText(mockTranslations.com_ui_natural_voice_conversation)).toHaveClass(
      'line-clamp-2',
      'min-h-10',
    );
    expect(screen.queryByText('Ready')).not.toBeInTheDocument();
  });

  it('does not enable the switch on click or rerender', () => {
    const view = render(<NaturalVoiceOption />);
    const control = screen.getByRole('switch', { name: 'Natural Voice Conversation' });
    fireEvent.click(control);
    view.rerender(<NaturalVoiceOption />);
    expect(control).toHaveAttribute('aria-checked', 'false');
  });

  it('remounts off without reading a persisted voice preference', () => {
    localStorage.setItem('naturalVoiceConversation', 'true');
    const view = render(<NaturalVoiceOption />);
    view.unmount();
    render(<NaturalVoiceOption />);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem('naturalVoiceConversation')).toBe('true');
    localStorage.removeItem('naturalVoiceConversation');
  });

  it('does not show a status sentence when voice is available', () => {
    mockUseNaturalVoice.mockReturnValue({
      enabled: true,
      listening: false,
      active: true,
      available: true,
      busy: false,
      status: 'Preparing conversation',
      toggle: jest.fn(),
      toggleConversation: jest.fn(),
      setNativeBusy: jest.fn(),
    });
    render(<NaturalVoiceOption />);
    expect(screen.getByRole('switch', { name: 'Natural Voice Conversation' })).toBeEnabled();
    expect(screen.queryByText('Preparing conversation')).not.toBeInTheDocument();
  });
});
