import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WhatsAppCompanySetupLine } from 'librechat-data-provider';
import type { ButtonHTMLAttributes } from 'react';
import translation from '~/locales/en/translation.json';
import Connections from './Connections';

jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

const mockStart = jest.fn();
const mockAccount: WhatsAppCompanySetupLine = {
  accountId: '811f6b55-a90d-4f67-9896-735df46a5440',
  lineId: '111f6b55-a90d-4f67-9896-735df46a5440',
  numberType: 'company',
  phoneNumber: '+886912345678',
  identity: 'pending',
  canPair: true,
  policy: {
    receivingEnabled: true,
    dailySummaryEnabled: true,
    timeZone: 'Asia/Taipei',
    revision: 1,
  },
};
let mockAccounts: WhatsAppCompanySetupLine[] = [mockAccount];
let mockConnectionsEnabled = true;
let mockSetupActive = true;
let mockSetupError = false;
let mockSetupFetching = false;
let mockSetupLoaded = true;
let mockConnectionActive = true;
let mockConnectionError = false;
let mockPhase: 'idle' | 'pairing' | 'connected' | 'stopped' = 'connected';
let mockDesiredRunning: boolean | undefined;
let mockIncludeQr = false;
let mockQrExpiresAt = '2099-01-01T00:00:00.000Z';

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    isAuthenticated: true,
    user: { id: 'synthetic-user', provider: 'leaf' },
  }),
}));
jest.mock('~/data-provider/Leaf/whatsapp', () => ({
  useWhatsAppSession: () => ({ session: { generation: 1 } }),
  useWhatsAppCompanySetup: () => ({
    active: mockSetupActive,
    data: mockSetupLoaded ? { lines: mockAccounts } : undefined,
    isFetching: mockSetupFetching,
    isError: mockSetupError,
  }),
}));
jest.mock('~/data-provider/Leaf/whatsappConnection', () => ({
  useWhatsAppOwnerScope: () => ({
    active: true,
    session: { generation: 1 },
    queryClient: { invalidateQueries: jest.fn(), removeQueries: jest.fn() },
    check: jest.fn(),
    key: ['leaf-whatsapp', 'synthetic-user', 1, 'synthetic-account'],
  }),
  whatsappAccountUrl: (accountId: string) => `/whatsapp/accounts/${accountId}`,
  useWhatsAppFeatures: () => ({
    data: { connections: mockConnectionsEnabled },
    isLoading: false,
    isError: false,
  }),
  useWhatsAppConnection: (
    _userId: string,
    _accountId: string,
    _enabled: boolean,
    includeQr: boolean,
  ) => {
    mockIncludeQr = includeQr;
    return {
      active: mockConnectionActive,
      data: {
        accountId: mockAccount.accountId,
        phase: mockPhase,
        desiredRunning: mockDesiredRunning ?? mockPhase !== 'idle',
        verifiedConnected: mockPhase === 'connected',
        ...(mockPhase === 'connected' || mockPhase === 'stopped'
          ? { lastConnectedAt: '2026-11-12T00:00:00.000Z' }
          : {}),
        ...(mockPhase === 'pairing' && includeQr
          ? { qrCode: 'synthetic-qr', qrExpiresAt: mockQrExpiresAt }
          : {}),
      },
      isLoading: false,
      isError: mockConnectionError,
      refetch: jest.fn(),
    };
  },
  useWhatsAppConnectionAction: () => ({ mutate: mockStart, isLoading: false, isError: false }),
}));

const i18n = i18next.createInstance();
let queryClient: QueryClient;
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation } } });
});
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mockAccounts = [mockAccount];
  mockConnectionsEnabled = true;
  mockSetupActive = true;
  mockSetupError = false;
  mockSetupFetching = false;
  mockSetupLoaded = true;
  mockConnectionActive = true;
  mockConnectionError = false;
  mockPhase = 'connected';
  mockDesiredRunning = undefined;
  mockStart.mockClear();
  mockIncludeQr = false;
  mockQrExpiresAt = '2099-01-01T00:00:00.000Z';
});

function mount() {
  return render(renderTree());
}

function renderTree() {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <Connections />
      </QueryClientProvider>
    </I18nextProvider>
  );
}

test('shows the assigned number and read-only policy without personal or receiver controls', () => {
  mount();
  expect(screen.getByText('+886912345678')).toBeInTheDocument();
  expect(screen.getByText('Receiving: On')).toBeInTheDocument();
  expect(screen.getByText('Daily summary: On · Asia/Taipei')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /stop receiving/i })).not.toBeInTheDocument();
});

test('keeps the assigned number in place when setup refreshes in the background', () => {
  mockSetupFetching = true;
  mockSetupLoaded = false;
  const rendered = mount();
  expect(screen.getByText(translation.com_ui_loading)).toBeInTheDocument();
  const refresh = () => rendered.rerender(renderTree());
  mockSetupLoaded = true;
  mockSetupFetching = false;
  refresh();
  const number = screen.getByText(mockAccount.phoneNumber!);
  mockSetupFetching = true;
  refresh();
  expect(screen.getByText(mockAccount.phoneNumber!)).toBe(number);
  expect(screen.queryByText(translation.com_ui_loading)).not.toBeInTheDocument();
});

test('does not start pairing on load and requests then displays the QR on demand', async () => {
  mockPhase = 'idle';
  const rendered = mount();
  expect(mockStart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
  await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'start' });
  mockPhase = 'pairing';
  rendered.rerender(renderTree());
  expect(
    screen.getByTitle('In WhatsApp, open Linked devices and scan this QR code.'),
  ).toBeInTheDocument();
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockIncludeQr).toBe(true);
});

test('requests an existing pairing QR explicitly instead of showing it on page load', () => {
  mockPhase = 'pairing';
  const rendered = mount();
  const title = 'In WhatsApp, open Linked devices and scan this QR code.';
  expect(screen.queryByTitle(title)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
  rendered.rerender(renderTree());
  expect(screen.getByTitle(title)).toBeInTheDocument();
  expect(mockIncludeQr).toBe(true);
});

test('does not display an expired QR after the holder requests it', () => {
  mockPhase = 'pairing';
  mockQrExpiresAt = '2000-01-01T00:00:00.000Z';
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
  expect(mockIncludeQr).toBe(true);
  expect(screen.queryByTitle(translation.com_ui_whatsapp_scan_qr)).not.toBeInTheDocument();
});

test('shows all assigned company numbers without requiring a default selection', () => {
  mockAccounts = [
    mockAccount,
    { ...mockAccount, accountId: 'second', phoneNumber: '+886912345679' },
  ];
  mount();
  expect(screen.getByText('+886912345678')).toBeInTheDocument();
  expect(screen.getByText('+886912345679')).toBeInTheDocument();
  expect(screen.queryByText(/More than one company number is assigned/)).not.toBeInTheDocument();
  expect(mockStart).not.toHaveBeenCalled();
});

test('pairing denial hides a cached QR and does not initiate a connection', () => {
  mockAccounts = [{ ...mockAccount, canPair: false }];
  mockPhase = 'pairing';
  mount();
  expect(
    screen.queryByTitle('In WhatsApp, open Linked devices and scan this QR code.'),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText('Contact your administrator to enable phone pairing.'),
  ).toBeInTheDocument();
  expect(mockStart).not.toHaveBeenCalled();
});

test('a private assigned number can request pairing without a company policy', async () => {
  mockAccounts = [{ ...mockAccount, numberType: 'private', policy: null, canPair: true }];
  mockPhase = 'idle';
  mount();
  expect(screen.getByText('Private number')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
  await waitFor(() => expect(mockStart).toHaveBeenCalledWith({ kind: 'start' }));
  expect(screen.queryByText('Receiving: On')).not.toBeInTheDocument();
});

test('lets a verified private number stop and resume receiving without requesting a QR', () => {
  mockAccounts = [
    { ...mockAccount, numberType: 'private', identity: 'verified', policy: null, canPair: false },
  ];
  const rendered = mount();

  fireEvent.click(screen.getByRole('button', { name: 'Stop receiving' }));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'stop' });

  mockStart.mockClear();
  mockPhase = 'stopped';
  mockDesiredRunning = false;
  rendered.rerender(renderTree());

  expect(screen.getByText('Receiving stopped.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Start receiving' }));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'resume' });
  expect(mockIncludeQr).toBe(false);
  expect(
    screen.queryByTitle('In WhatsApp, open Linked devices and scan this QR code.'),
  ).not.toBeInTheDocument();
});

test('a company number with no policy cannot pair', () => {
  mockAccounts = [{ ...mockAccount, policy: null, canPair: false }];
  mockPhase = 'idle';
  mount();
  expect(
    screen.getByText('Your administrator needs to finish setting up this company number.'),
  ).toBeInTheDocument();
  expect(mockStart).not.toHaveBeenCalled();
});

test('lets the assigned holder cancel an unfinished pairing QR', () => {
  mockPhase = 'pairing';
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel pairing' }));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'cancel' });
});

test('offers an explicit retry when the receiver stopped but receiving is still enabled', () => {
  mockPhase = 'stopped';
  mount();
  expect(
    screen.getByText(
      'The connection stopped while receiving is enabled. Retry the connection if needed.',
    ),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'start' });
});

test('allows an explicit QR request after a stopped receiver is disabled', () => {
  mockPhase = 'stopped';
  mockDesiredRunning = false;
  mount();
  expect(
    screen.queryByText(
      'The connection stopped while receiving is enabled. Retry the connection if needed.',
    ),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'start' });
});

test('retains the assigned phone when the receiver feature is unavailable', () => {
  mockConnectionsEnabled = false;
  mockPhase = 'idle';
  mount();
  expect(screen.getByText('+886912345678')).toBeInTheDocument();
  expect(mockStart).not.toHaveBeenCalled();
});

test.each(['setup error', 'setup inactive', 'connection error', 'connection inactive'])(
  '%s hides the previously rendered cached QR',
  (failure) => {
    mockPhase = 'pairing';
    const rendered = mount();
    const title = 'In WhatsApp, open Linked devices and scan this QR code.';
    expect(screen.queryByTitle(title)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Request QR code' }));
    rendered.rerender(renderTree());
    expect(screen.getByTitle(title)).toBeInTheDocument();
    if (failure === 'setup error') mockSetupError = true;
    if (failure === 'setup inactive') mockSetupActive = false;
    if (failure === 'connection error') mockConnectionError = true;
    if (failure === 'connection inactive') mockConnectionActive = false;
    rendered.rerender(renderTree());
    expect(screen.queryByTitle(title)).not.toBeInTheDocument();
    expect(mockStart).not.toHaveBeenCalled();
  },
);
