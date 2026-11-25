/* eslint-disable i18next/no-literal-string */
import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import LeafWorkspaceGate from '~/routes/LeafWorkspaceGate';

const mockAuth = jest.fn();
const mockLifecycle = jest.fn();
const mockCurrentContext = jest.fn();

jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => mockLifecycle(),
}));
jest.mock('~/data-provider/Leaf/context', () => ({
  currentContext: (value: unknown) => mockCurrentContext(value),
}));

function renderGate(path = '/assistant') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/assistant"
          element={
            <LeafWorkspaceGate>
              <div data-testid="assistant" />
            </LeafWorkspaceGate>
          }
        />
        <Route path="/setup" element={<div data-testid="setup" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('LeafWorkspaceGate', () => {
  beforeEach(() => {
    mockAuth.mockReturnValue({ user: { provider: 'leaf' } });
    mockLifecycle.mockReturnValue({ context: { data: { room: { state: 'PENDING' } } } });
    mockCurrentContext.mockImplementation((value) => value);
  });

  it('sends a LEAF user without a ready workspace to the setup flow', async () => {
    renderGate();

    expect(await screen.findByTestId('setup')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant')).not.toBeInTheDocument();
  });

  it('lets a LEAF user with a ready workspace enter the application', () => {
    mockLifecycle.mockReturnValue({ context: { data: { room: { state: 'READY' } } } });

    renderGate();

    expect(screen.getByTestId('assistant')).toBeInTheDocument();
    expect(screen.queryByTestId('setup')).not.toBeInTheDocument();
  });

  it('does not gate native users or while context is still loading', () => {
    mockAuth.mockReturnValue({ user: { provider: 'local' } });
    renderGate();
    expect(screen.getByTestId('assistant')).toBeInTheDocument();

    mockAuth.mockReturnValue({ user: { provider: 'leaf' } });
    mockLifecycle.mockReturnValue({ context: { data: null } });
    renderGate();
    expect(screen.getAllByTestId('assistant')).toHaveLength(2);
  });
});
