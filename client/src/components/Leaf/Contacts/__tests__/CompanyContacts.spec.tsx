import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axios from 'axios';
import type {
  ButtonHTMLAttributes,
  ForwardedRef,
  HTMLAttributes,
  InputHTMLAttributes,
} from 'react';
import type { WhatsAppCompanyContactsPage } from '../../../../../../packages/data-provider/src/whatsappCompanyContacts';
import CompanyContacts from '../CompanyContacts';

const mockNavigate = jest.fn();
const mockUseCompanyContacts = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('~/data-provider/Leaf/companyContacts', () => ({
  ...jest.requireActual('~/data-provider/Leaf/companyContacts'),
  useWhatsAppCompanyContacts: (...args: unknown[]) => mockUseCompanyContacts(...args),
}));
jest.mock('@librechat/client', () => {
  const mockReact = jest.requireActual('react');
  return {
    Alert: (props: HTMLAttributes<HTMLDivElement>) => mockReact.createElement('div', props),
    Button: (props: ButtonHTMLAttributes<HTMLButtonElement>) =>
      mockReact.createElement('button', { type: 'button', ...props }),
    Input: mockReact.forwardRef(
      (props: InputHTMLAttributes<HTMLInputElement>, ref: ForwardedRef<HTMLInputElement>) =>
        mockReact.createElement('input', { ...props, ref }),
    ),
  };
});

const companyPage: WhatsAppCompanyContactsPage = {
  items: [
    {
      chatId: '12025550123-123456@g.us',
      contactId: '12025550123@s.whatsapp.net',
      observedName: 'Facilities group',
      firstSeenAt: '2026-10-11T12:00:00.000000Z',
      lastSeenAt: '2026-10-12T08:30:00.000000Z',
      lastSourceMessageId: 'message-7',
    },
  ],
  nextCursor: null,
};

beforeEach(() => {
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_POST'));
  mockNavigate.mockClear();
  mockUseCompanyContacts.mockReturnValue({
    active: true,
    data: { pages: [companyPage] },
    error: null,
    fetchNextPage: jest.fn(),
    hasNextPage: false,
    isFetching: false,
    isLoading: false,
    isSearchPending: false,
    refetch: jest.fn(),
    assertCurrent: jest.fn(),
  });
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test('shows company-source fields and opens the exact observed chat id', () => {
  render(<CompanyContacts userId="user-A" accountId="company/line" />);
  expect(
    screen.getByRole('heading', { name: 'com_ui_contacts_company_title' }),
  ).toBeInTheDocument();
  expect(screen.getByText('12025550123@s.whatsapp.net')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Facilities group/ }));
  expect(mockNavigate).toHaveBeenCalledWith(
    '/whatsapp?accountId=company%2Fline&chatId=12025550123-123456%40g.us',
  );
  expect(axios.post).not.toHaveBeenCalled();
});
