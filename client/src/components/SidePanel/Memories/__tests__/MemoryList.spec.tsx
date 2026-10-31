import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { fireEvent, render, screen } from '@testing-library/react';
import MemoryList from '../MemoryList';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('../MemoryCard', () => ({
  __esModule: true,
  default: () => null,
}));

describe('MemoryList', () => {
  test('shows a retry action instead of an empty result when loading memories failed', () => {
    const onRetry = jest.fn();
    render(<MemoryList memories={[]} hasUpdateAccess={false} isError onRetry={onRetry} />);

    expect(screen.getByText('com_ui_memories_read_error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
