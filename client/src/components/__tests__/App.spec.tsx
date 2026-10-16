import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import App from '../../App';
import { ApiErrorBoundaryProvider } from '../../hooks/ApiErrorBoundaryContext';

jest.mock('../../hooks', () => ({
  useApiErrorBoundary: jest.requireActual('../../hooks/ApiErrorBoundaryContext')
    .useApiErrorBoundary,
  ScreenshotProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('react-dnd', () => ({
  DndProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('react-dnd-html5-backend', () => ({ HTML5Backend: {} }));
jest.mock('@librechat/client', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Toast: () => null,
  useInputModality: () => undefined,
}));
jest.mock('../../a11y', () => ({
  LiveAnnouncer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../routes', () => ({ router: {} }));
jest.mock('../../components/System/WakeLockManager', () => () => null);
jest.mock('../../components/System/LanguageSync', () => () => null);
jest.mock('../../components/QueryDevtoolsGate', () => () => null);
jest.mock('../../utils/getThemeFromEnv', () => ({ getThemeFromEnv: () => null }));
jest.mock('../../store/fontSize', () => ({ initializeFontSize: () => undefined }));
jest.mock('react-router-dom', () => ({
  RouterProvider: () => {
    const client = jest.requireActual('@tanstack/react-query').useQueryClient();
    const { error } = jest
      .requireActual('../../hooks/ApiErrorBoundaryContext')
      .useApiErrorBoundary();
    return (
      <div data-testid="cache-owner" data-client-id={client.getQueryData(['owner'])}>
        {error ? 'auth-error' : 'ready'}
      </div>
    );
  },
}));

let observedClient: ReturnType<typeof useQueryClient>;
jest.mock('@radix-ui/react-toast', () => ({
  Provider: ({ children }: { children: React.ReactNode }) => {
    observedClient = jest.requireActual('@tanstack/react-query').useQueryClient();
    return <>{children}</>;
  },
  Viewport: () => null,
}));

describe('App query cache lifetime', () => {
  it('retains the same cache after an actual query 401 publishes an auth error', async () => {
    render(
      <ApiErrorBoundaryProvider value={undefined}>
        <App />
      </ApiErrorBoundaryProvider>,
    );
    const initialClient = observedClient;
    initialClient.setQueryData(['owner'], 'original-cache');
    const load = jest.fn(async () => 'cached');
    await initialClient.fetchQuery({ queryKey: ['work'], queryFn: load, staleTime: Infinity });

    await act(async () => {
      await expect(
        initialClient.fetchQuery({
          queryKey: ['rejected'],
          queryFn: async () => {
            throw { response: { status: 401 } };
          },
          retry: false,
        }),
      ).rejects.toEqual({ response: { status: 401 } });
    });

    expect(screen.getByTestId('cache-owner')).toHaveTextContent('auth-error');
    expect(observedClient).toBe(initialClient);
    expect(screen.getByTestId('cache-owner')).toHaveAttribute('data-client-id', 'original-cache');
    expect(observedClient.getQueryData(['work'])).toBe('cached');
    await observedClient.fetchQuery({ queryKey: ['work'], queryFn: load, staleTime: Infinity });
    expect(load).toHaveBeenCalledTimes(1);
    initialClient.clear();
  });
});
