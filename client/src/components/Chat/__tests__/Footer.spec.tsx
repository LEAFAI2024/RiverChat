import React from 'react';
import { render, screen, renderHook } from '@testing-library/react';
import '@testing-library/jest-dom/extend-expect';
import TagManager from 'react-gtm-module';
import { useGetStartupConfig } from '~/data-provider';
import Footer, { useLandingFooter } from '../Footer';
let mockProvider = 'local';
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { provider: mockProvider } }),
}));

jest.mock('react-gtm-module', () => ({
  __esModule: true,
  default: { initialize: jest.fn() },
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: jest.fn(() => ({ data: undefined, isFetching: false, error: null })),
}));

const mockTranslations: Record<string, string> = {
  com_ui_latest_footer: 'Every AI for Everyone.',
  com_ui_privacy_policy: 'Privacy policy',
  com_ui_terms_of_service: 'Terms of service',
};

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => mockTranslations[key] ?? key,
}));

describe('Footer', () => {
  beforeEach(() => {
    mockProvider = 'local';
    jest.mocked(TagManager.initialize).mockClear();
  });
  test('LEAF has no default LibreChat promotional version footer', () => {
    mockProvider = 'leaf';
    const { container } = render(<Footer startupConfig={null} />);
    expect(screen.queryByRole('link', { name: /LibreChat/ })).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });
  test('LEAF retains configured policy links', () => {
    mockProvider = 'leaf';
    render(
      <Footer
        startupConfig={{
          interface: { privacyPolicy: { externalUrl: 'https://example.com/privacy' } },
        }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      'https://example.com/privacy',
    );
    expect(screen.queryByText(/LibreChat/)).toBeNull();
  });
  test('opens the default LibreChat site link in a new tab', () => {
    render(<Footer startupConfig={null} />);
    const link = screen.getByRole('link', { name: /LibreChat/ });
    expect(link).toHaveAttribute('href', 'https://librechat.ai');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('opens custom footer markdown links in a new tab', () => {
    render(<Footer startupConfig={{ customFooter: '[Docs](https://example.com/docs)' }} />);
    const link = screen.getByRole('link', { name: 'Docs' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('does not initialize analytics outside the consent flow', () => {
    const startupConfig = { customFooter: 'Operator footer', analyticsGtmId: 'GTM-TEST' };
    render(<Footer startupConfig={startupConfig} />);
    expect(TagManager.initialize).not.toHaveBeenCalled();
  });

  test('keeps privacy policy and terms of service links in the same tab', () => {
    render(
      <Footer
        startupConfig={{
          interface: {
            privacyPolicy: { externalUrl: 'https://example.com/privacy' },
            termsOfService: { externalUrl: 'https://example.com/terms' },
          },
        }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Privacy policy' })).not.toHaveAttribute('target');
    expect(screen.getByRole('link', { name: 'Terms of service' })).not.toHaveAttribute('target');
  });

  test('leaves the policy links behind once a conversation starts', () => {
    render(
      <Footer
        configuredOnly
        startupConfig={{
          customFooter: 'Operator policy',
          interface: {
            privacyPolicy: { externalUrl: 'https://example.com/privacy' },
            termsOfService: { externalUrl: 'https://example.com/terms' },
          },
        }}
      />,
    );

    expect(screen.getByText('Operator policy')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Privacy policy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Terms of service' })).not.toBeInTheDocument();
  });

  /** `externalUrl` is an optional string, so an operator can set it to nothing;
   *  a link to a blank url points back at the page the reader is on. */
  test('treats a blank policy url as a policy the deployment never published', () => {
    const { container } = render(
      <Footer
        startupConfig={{
          interface: {
            privacyPolicy: { externalUrl: '  ' },
            termsOfService: { externalUrl: '' },
          },
        }}
      />,
    );

    expect(screen.queryByRole('link', { name: 'Privacy policy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Terms of service' })).not.toBeInTheDocument();
    expect(container.querySelector('a[href=""]')).toBeNull();
  });

  test('places no bar in a conversation whose deployment configured only policies', () => {
    const { container } = render(
      <Footer
        configuredOnly
        startupConfig={{
          interface: {
            privacyPolicy: { externalUrl: 'https://example.com/privacy' },
            termsOfService: { externalUrl: 'https://example.com/terms' },
          },
        }}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe('useLandingFooter', () => {
  const mockUseGetStartupConfig = useGetStartupConfig as jest.Mock;

  afterEach(() => {
    mockUseGetStartupConfig.mockImplementation(() => ({ data: undefined }));
    delete window.__LIBRECHAT_CONFIG__;
  });

  /** The shell's answer is read once at module load, so each case loads Footer
   *  fresh against the document it is given. */
  const loadHook = (shell?: { landingFooter?: boolean }): typeof useLandingFooter => {
    if (shell) {
      window.__LIBRECHAT_CONFIG__ = shell;
    }
    let hook: typeof useLandingFooter = useLandingFooter;
    jest.isolateModules(() => {
      hook = (jest.requireActual('../Footer') as typeof import('../Footer')).useLandingFooter;
    });
    return hook;
  };

  test('keeps the welcome screen footer unless the resolved config turns it off', () => {
    mockUseGetStartupConfig.mockImplementation(() => ({ data: {}, isSuccess: true }));
    expect(renderHook(() => useLandingFooter()).result.current).toBe(true);

    mockUseGetStartupConfig.mockImplementation(() => ({
      data: { interface: {} },
      isSuccess: true,
    }));
    expect(renderHook(() => useLandingFooter()).result.current).toBe(true);

    mockUseGetStartupConfig.mockImplementation(() => ({
      data: { interface: { landingFooter: false } },
      isSuccess: true,
    }));
    expect(renderHook(() => useLandingFooter()).result.current).toBe(false);
  });

  test('holds the shell answer while the config is unresolved', () => {
    mockUseGetStartupConfig.mockImplementation(() => ({ data: undefined, isSuccess: false }));

    const off = loadHook({ landingFooter: false });
    expect(renderHook(() => off()).result.current).toBe(false);

    const on = loadHook({ landingFooter: true });
    expect(renderHook(() => on()).result.current).toBe(true);
  });

  test('reads a shell that carries no answer as the default', () => {
    mockUseGetStartupConfig.mockImplementation(() => ({ data: undefined, isSuccess: false }));

    const hook = loadHook();
    expect(renderHook(() => hook()).result.current).toBe(true);
  });

  test('prefers the resolved config over the shell', () => {
    mockUseGetStartupConfig.mockImplementation(() => ({
      data: { interface: { landingFooter: true } },
      isSuccess: true,
    }));

    const hook = loadHook({ landingFooter: false });
    expect(renderHook(() => hook()).result.current).toBe(true);
  });
});
