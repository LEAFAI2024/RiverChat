import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';

jest.mock('~/components/Auth', () => ({
  Login: () => null,
  VerifyEmail: () => null,
  Registration: () => null,
  ResetPassword: () => null,
  ApiErrorWatcher: () => null,
  TwoFactorScreen: () => null,
  RequestPasswordReset: () => null,
}));

jest.mock('~/components/Agents/MarketplaceContext', () => ({
  MarketplaceProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('~/components/Agents/Marketplace', () => () => null);
jest.mock('~/components/OAuth', () => ({
  OAuthSuccess: () => null,
  OAuthError: () => null,
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('../RouteErrorBoundary', () => () => null);
jest.mock('../Layouts/Startup', () => () => null);
jest.mock('../Layouts/Login', () => () => null);
jest.mock('../Dashboard', () => ({
  __esModule: true,
  default: { path: 'dashboard', element: null },
}));
jest.mock('../ShareRoute', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../ChatRoute', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../Search', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../Root', () => ({
  __esModule: true,
  default: () => null,
}));

import { router } from '../index';

type RouteNode = {
  path?: string;
  children?: RouteNode[];
};

function flattenPaths(routes: RouteNode[]): string[] {
  return routes.flatMap((route) => [
    ...(route.path ? [route.path] : []),
    ...(route.children ? flattenPaths(route.children) : []),
  ]);
}

function flattenRoutes(routes: RouteObject[]): RouteObject[] {
  return routes.flatMap((route) => [route, ...flattenRoutes(route.children ?? [])]);
}

describe('skills routes', () => {
  it('registers the explicit /skills/new route', () => {
    const paths = flattenPaths((router as unknown as { routes: RouteNode[] }).routes);

    expect(paths).toContain('skills/new');
  });
});

describe('chat entry routes', () => {
  it.each(['/c', '/c/'])('redirects %s to an explicit new conversation', async (entry) => {
    const routes = flattenRoutes(router.routes).filter(
      (route) => route.path === 'c' || route.path === 'c/:conversationId',
    );
    const memoryRouter = createMemoryRouter(routes, { initialEntries: [entry] });
    render(<RouterProvider router={memoryRouter} />);
    await waitFor(() => expect(memoryRouter.state.location.pathname).toBe('/c/new'));
    expect(memoryRouter.state.historyAction).toBe('REPLACE');
    memoryRouter.dispose();
  });

  it('preserves an explicit conversation ID without redirecting', () => {
    const routes = flattenRoutes(router.routes).filter(
      (route) => route.path === 'c' || route.path === 'c/:conversationId',
    );
    const memoryRouter = createMemoryRouter(routes, { initialEntries: ['/c/existing-id'] });
    render(<RouterProvider router={memoryRouter} />);
    expect(memoryRouter.state.location.pathname).toBe('/c/existing-id');
    memoryRouter.dispose();
  });
});
