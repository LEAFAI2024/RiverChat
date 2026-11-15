import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Assistant from '../Assistant';

const mockOpen = jest.fn();
const mockMaster = jest.fn();
let mockLocationState: unknown;
let mockReady = false;
let mockError = false;
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      data: { room: mockReady ? { state: 'READY', type: 'single', groupIds: ['764'] } : null },
    },
  }),
}));
jest.mock('~/data-provider/Leaf/useMasterConversation', () => (...args: unknown[]) => {
  mockMaster(...args);
  return { open: mockOpen, openError: mockError, opening: false };
});
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useLocation: () => ({ state: mockLocationState }),
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: {} }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

beforeEach(() => {
  mockReady = false;
  mockError = false;
  mockOpen.mockReset();
  mockMaster.mockReset();
  mockLocationState = undefined;
});

it('does not bootstrap a Master on an existing-only return', () => {
  mockLocationState = { existingMasterOnly: true };
  render(<Assistant />);
  expect(mockMaster).toHaveBeenLastCalledWith(expect.any(Function), undefined, { replace: true }, { allowBootstrap: false });
});

it('opens Master once after the Group is ready', async () => {
  const view = () => (
    <StrictMode>
      <Assistant />
    </StrictMode>
  );
  const { rerender } = render(view());
  expect(mockOpen).not.toHaveBeenCalled();
  mockReady = true;
  rerender(view());
  await waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(1));
  rerender(view());
  expect(mockOpen).toHaveBeenCalledTimes(1);
});

it('keeps an opening failure visible and lets the user retry', () => {
  mockError = true;
  render(<Assistant />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_master_open_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  expect(mockOpen).toHaveBeenCalledTimes(1);
});
