import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { RecoilRoot, useRecoilValue } from 'recoil';
import ConversationModeSwitch from './ConversationModeSwitch';
import { render, fireEvent } from 'test/layout-test-utils';
import store from '~/store/settings';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

function AutoSendValue() {
  const value = useRecoilValue(store.autoSendText);
  return <output data-testid="auto-send-value">{value}</output>;
}

describe('ConversationModeSwitch', () => {
  let mockSetConversationMode: jest.Mock<void, [boolean]> | ((value: boolean) => void) | undefined;

  beforeEach(() => {
    mockSetConversationMode = jest.fn();
  });

  afterEach(() => {
    localStorage.removeItem('autoSendText');
  });

  it('renders correctly', () => {
    const { getByTestId } = render(
      <RecoilRoot>
        <ConversationModeSwitch />
      </RecoilRoot>,
    );

    expect(getByTestId('ConversationMode')).toBeInTheDocument();
  });

  it('calls onCheckedChange when the switch is toggled', () => {
    const { getByTestId } = render(
      <RecoilRoot>
        <ConversationModeSwitch onCheckedChange={mockSetConversationMode} />
      </RecoilRoot>,
    );
    const switchElement = getByTestId('ConversationMode');
    fireEvent.click(switchElement);

    expect(mockSetConversationMode).toHaveBeenCalledWith(true);
  });

  it.each([-1, 11])('does not rewrite native dictation auto-send %s when toggled', (value) => {
    localStorage.setItem('autoSendText', JSON.stringify(value));
    const { getByTestId } = render(
      <RecoilRoot>
        <ConversationModeSwitch />
        <AutoSendValue />
      </RecoilRoot>,
    );
    const switchElement = getByTestId('ConversationMode');

    expect(getByTestId('auto-send-value')).toHaveTextContent(String(value));
    fireEvent.click(switchElement);
    expect(getByTestId('auto-send-value')).toHaveTextContent(String(value));
    fireEvent.click(switchElement);
    expect(getByTestId('auto-send-value')).toHaveTextContent(String(value));
    expect(localStorage.getItem('autoSendText')).toBe(JSON.stringify(value));
  });
});
