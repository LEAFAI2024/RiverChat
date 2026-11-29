import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { markLeafWorkspaceSetupComplete } from '~/data-provider/Leaf/onboarding';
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
    window.localStorage.clear();
    mockAuth.mockReturnValue({
      user: { id: 'first-time-gate-user', provider: 'leaf' },
    });
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'PENDING' } } },
    });
    mockCurrentContext.mockImplementation((value) => value);
  });

  it('sends a first-time LEAF user to setup even when a workspace is already ready', async () => {
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'READY' } } },
    });

    renderGate();

    expect(await screen.findByTestId('setup')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant')).not.toBeInTheDocument();
  });

  it('lets a LEAF user enter only after explicit setup completion and a ready workspace', () => {
    markLeafWorkspaceSetupComplete('first-time-gate-user');
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'READY' } } },
    });

    renderGate();

    expect(screen.getByTestId('assistant')).toBeInTheDocument();
    expect(screen.queryByTestId('setup')).not.toBeInTheDocument();
  });

  it('keeps a completed LEAF user in setup when the workspace is no longer ready', async () => {
    markLeafWorkspaceSetupComplete('first-time-gate-user');

    renderGate();

    expect(await screen.findByTestId('setup')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant')).not.toBeInTheDocument();
  });

  it('does not gate native users', () => {
    mockAuth.mockReturnValue({ user: { provider: 'local' } });
    renderGate();
    expect(screen.getByTestId('assistant')).toBeInTheDocument();
  });
});
