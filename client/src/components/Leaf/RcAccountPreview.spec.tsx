import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RcAccountPreview from './RcAccountPreview';
import { requestRcPreview } from './rcPreviewTransport';

jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    ...props
  }: React.PropsWithChildren<React.ButtonHTMLAttributes<HTMLButtonElement>>) => (
    <button {...props}>{children}</button>
  ),
}));
jest.mock('librechat-data-provider', () => ({
  apiBaseUrl: () => '',
  getTokenHeader: () => 'token',
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
let mockSessionCurrent = true;
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('./rcPreviewTransport', () => ({ requestRcPreview: jest.fn() }));
jest.mock('./RcAccountSelector', () => ({
  RcAccountSelector: ({ state }: { state: { status: string } }) => (
    <div data-testid="state">{state.status}</div>
  ),
}));

const request = jest.mocked(requestRcPreview);
beforeEach(() => {
  request.mockReset();
  mockSessionCurrent = true;
});
it('creates eligible accounts before reading the list', async () => {
  request
    .mockResolvedValueOnce({ status: 204, body: null })
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } });
  render(<RcAccountPreview accountId="account" />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('ready'));
  expect(request.mock.calls[0][0]).toContain('/rc/accounts/ensure');
  expect(request.mock.calls[0][4]).toBe('POST');
  expect(request.mock.calls[1][0]).toContain('/rc/accounts');
});
it('does not fetch a list when provisioning is denied', async () => {
  request.mockResolvedValueOnce({ status: 403, body: null });
  render(<RcAccountPreview accountId="account" />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('forbidden'));
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not treat an unexpected successful provisioning body as a list', async () => {
  request.mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } });
  render(<RcAccountPreview accountId="account" />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('unavailable'));
  expect(request).toHaveBeenCalledTimes(1);
});
it('does not read the list if the session changes during provisioning', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(<RcAccountPreview accountId="account" />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  mockSessionCurrent = false;
  await act(async () => {
    resolve({ status: 204, body: null });
  });
  expect(request).toHaveBeenCalledTimes(1);
});
