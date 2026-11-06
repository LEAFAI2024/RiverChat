import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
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
let mockPhase: 'idle' | 'pairing' | 'connected' = 'connected';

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
  useWhatsAppFeatures: () => ({
    data: { connections: mockConnectionsEnabled },
    isLoading: false,
    isError: false,
  }),
  useWhatsAppConnection: () => ({
    active: mockConnectionActive,
    data: {
      accountId: mockAccount.accountId,
      phase: mockPhase,
      desiredRunning: mockPhase !== 'idle',
      verifiedConnected: mockPhase === 'connected',
      ...(mockPhase === 'pairing'
        ? { qrCode: 'synthetic-qr', qrExpiresAt: '2099-01-01T00:00:00.000Z' }
        : {}),
    },
    isLoading: false,
    isError: mockConnectionError,
    refetch: jest.fn(),
  }),
  useWhatsAppConnectionAction: () => ({ mutate: mockStart, isLoading: false, isError: false }),
}));

const i18n = i18next.createInstance();
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation } } });
});
beforeEach(() => {
  mockAccounts = [mockAccount];
  mockConnectionsEnabled = true;
  mockSetupActive = true;
  mockSetupError = false;
  mockSetupFetching = false;
  mockSetupLoaded = true;
  mockConnectionActive = true;
  mockConnectionError = false;
  mockPhase = 'connected';
  mockStart.mockClear();
});

function mount() {
  return render(
    <I18nextProvider i18n={i18n}>
      <Connections />
    </I18nextProvider>,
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
  const refresh = () =>
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <Connections />
      </I18nextProvider>,
    );
  mockSetupLoaded = true;
  mockSetupFetching = false;
  refresh();
  const number = screen.getByText(mockAccount.phoneNumber!);
  mockSetupFetching = true;
  refresh();
  expect(screen.getByText(mockAccount.phoneNumber!)).toBe(number);
  expect(screen.queryByText(translation.com_ui_loading)).not.toBeInTheDocument();
});

test('initiates pairing once and displays the QR for the assigned number', async () => {
  mockPhase = 'idle';
  const rendered = mount();
  await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
  expect(mockStart).toHaveBeenCalledWith({ kind: 'start' });
  mockPhase = 'pairing';
  rendered.rerender(
    <I18nextProvider i18n={i18n}>
      <Connections />
    </I18nextProvider>,
  );
  expect(
    screen.getByTitle('In WhatsApp, open Linked devices and scan this QR code.'),
  ).toBeInTheDocument();
  expect(mockStart).toHaveBeenCalledTimes(1);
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

test('a private assigned number can pair without a company policy', async () => {
  mockAccounts = [{ ...mockAccount, numberType: 'private', policy: null, canPair: true }];
  mockPhase = 'idle';
  mount();
  expect(screen.getByText('Private number')).toBeInTheDocument();
  await waitFor(() => expect(mockStart).toHaveBeenCalledWith({ kind: 'start' }));
  expect(screen.queryByText('Receiving: On')).not.toBeInTheDocument();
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
    expect(screen.getByTitle(title)).toBeInTheDocument();
    if (failure === 'setup error') mockSetupError = true;
    if (failure === 'setup inactive') mockSetupActive = false;
    if (failure === 'connection error') mockConnectionError = true;
    if (failure === 'connection inactive') mockConnectionActive = false;
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <Connections />
      </I18nextProvider>,
    );
    expect(screen.queryByTitle(title)).not.toBeInTheDocument();
    expect(mockStart).not.toHaveBeenCalled();
  },
);
