import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, LabelHTMLAttributes } from 'react';
import AdminErrorLogs from '../ErrorLogs';

const mockUseAdminErrorLogs = jest.fn();

jest.mock('~/data-provider/Admin', () => ({
  useAdminErrorLogs: (...args: unknown[]) => mockUseAdminErrorLogs(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/utils/date', () => ({
  formatDisplayDateTime: (date: Date) => date.toISOString(),
}));
jest.mock(
  '@librechat/client',
  () => {
    const React = jest.requireActual<typeof import('react')>('react');
    return {
      Button: ({
        children,
        variant: _variant,
        ...props
      }: ButtonHTMLAttributes<HTMLButtonElement> & {
        variant?: string;
      }) => React.createElement('button', props, children),
      Input: (props: InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props),
      Label: (props: LabelHTMLAttributes<HTMLLabelElement>) => React.createElement('label', props),
    };
  },
  { virtual: true },
);

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

function mockResult(overrides: Record<string, unknown> = {}) {
  mockUseAdminErrorLogs.mockReturnValue({
    data: undefined,
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: jest.fn(),
    ...overrides,
  });
}

describe('AdminErrorLogs', () => {
  it('shows loading state', () => {
    mockResult({ isLoading: true });

    render(<AdminErrorLogs />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_error_logs_loading');
  });

  it('shows safe error metadata without a raw message column', () => {
    mockResult({
      data: {
        records: [
          {
            timestamp: '2026-11-09T09:30:00.000Z',
            source: 'api',
            errorName: 'ProviderError',
            errorCode: 'PROVIDER_UNAVAILABLE',
            requestId: 'req-123',
          },
        ],
        total: 1,
        limit: 50,
        offset: 0,
        retentionDays: 14,
        rawDetailsExposed: false,
      },
    });

    render(<AdminErrorLogs />);

    expect(screen.getByText('ProviderError')).toBeInTheDocument();
    expect(screen.getByText('PROVIDER_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByText('req-123')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_error_logs_raw_message')).not.toBeInTheDocument();
  });

  it('shows an empty result state', () => {
    mockResult({
      data: {
        records: [],
        total: 0,
        limit: 50,
        offset: 0,
        retentionDays: 14,
        rawDetailsExposed: false,
      },
    });

    render(<AdminErrorLogs />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_error_logs_empty');
  });

  it('explains the server page limit when more results exist', () => {
    mockResult({
      data: {
        records: [],
        total: 2000,
        limit: 50,
        offset: 0,
        retentionDays: 14,
        rawDetailsExposed: false,
      },
    });

    render(<AdminErrorLogs />);

    expect(screen.getByRole('note')).toHaveTextContent('com_ui_error_logs_page_limit');
  });

  it('shows a safe failure and a retry action', () => {
    mockResult({ error: new Error('private server diagnostic') });

    render(<AdminErrorLogs />);

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_error_logs_unavailable');
    expect(screen.queryByText('private server diagnostic')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_error_logs_retry' })).toBeInTheDocument();
  });

  it('applies source filters and moves between result pages', () => {
    mockResult({
      data: {
        records: [],
        total: 125,
        limit: 50,
        offset: 0,
        retentionDays: 14,
        rawDetailsExposed: false,
      },
    });

    render(<AdminErrorLogs />);
    fireEvent.change(screen.getByLabelText('com_ui_error_logs_source'), {
      target: { value: 'api' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_error_logs_apply' }));
    const filteredQuery =
      mockUseAdminErrorLogs.mock.calls[mockUseAdminErrorLogs.mock.calls.length - 1]?.[0];
    expect(filteredQuery).toMatchObject({ source: 'api', offset: 0 });

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_error_logs_next' }));
    const nextPageQuery =
      mockUseAdminErrorLogs.mock.calls[mockUseAdminErrorLogs.mock.calls.length - 1]?.[0];
    expect(nextPageQuery).toMatchObject({ offset: 50 });
  });
});
