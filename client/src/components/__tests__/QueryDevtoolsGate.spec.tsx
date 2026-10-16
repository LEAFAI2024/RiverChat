import { render, screen, waitFor } from '@testing-library/react';
import QueryDevtoolsGate, { shouldEnableQueryDevtools } from '../QueryDevtoolsGate';

jest.mock('@tanstack/react-query-devtools/production', () => ({
  ReactQueryDevtools: () => <div data-testid="query-devtools" />,
}));

describe('QueryDevtoolsGate', () => {
  it('keeps query devtools disabled in production by default', () => {
    expect(shouldEnableQueryDevtools({ isDevelopment: false, config: undefined })).toBe(false);

    const { container } = render(<QueryDevtoolsGate isDevelopment={false} config={undefined} />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('query-devtools')).not.toBeInTheDocument();
  });

  it('keeps query devtools disabled in local development without explicit opt-in', () => {
    expect(shouldEnableQueryDevtools({ isDevelopment: true, config: undefined })).toBe(false);
    const { container } = render(<QueryDevtoolsGate isDevelopment={true} config={undefined} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('query-devtools')).not.toBeInTheDocument();
  });
  it('enables local development diagnostics only with explicit opt-in', async () => {
    render(<QueryDevtoolsGate isDevelopment config={{ enableQueryDevtools: true }} />);
    await waitFor(() => expect(screen.getByTestId('query-devtools')).toBeInTheDocument());
  });
  it('an explicit false flag remains disabled in development', () => {
    expect(
      shouldEnableQueryDevtools({ isDevelopment: true, config: { enableQueryDevtools: false } }),
    ).toBe(false);
  });

  it('enables query devtools in production when the server-injected flag is true', async () => {
    render(<QueryDevtoolsGate isDevelopment={false} config={{ enableQueryDevtools: true }} />);

    await waitFor(() => expect(screen.getByTestId('query-devtools')).toBeInTheDocument());
  });
});
