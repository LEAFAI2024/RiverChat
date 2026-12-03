import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
        <Route path="/onboarding" element={<div data-testid="onboarding" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('LeafWorkspaceGate', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockAuth.mockReturnValue({ user: { id: 'first-time-gate-user', provider: 'leaf' } });
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'PENDING' } } },
    });
    mockCurrentContext.mockImplementation((value) => value);
  });

  it.each(['local', 'leaf'])('sends a new %s user to onboarding before workspace setup', async (provider) => {
    mockAuth.mockReturnValue({ user: { id: 'new-user', provider, onboardingStatus: 'required' } });
    renderGate();
    expect(await screen.findByTestId('onboarding')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant')).not.toBeInTheDocument();
  });

  it('sends a newly provisioned user to setup even when a workspace is already ready', async () => {
    mockAuth.mockReturnValue({
      user: {
        id: 'first-time-gate-user',
        provider: 'leaf',
        leafWorkspaceSetupStatus: 'required',
      },
    });
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'READY' } } },
    });

    renderGate();

    expect(await screen.findByTestId('setup')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant')).not.toBeInTheDocument();
  });

  it('lets a pre-feature legacy account skip setup without a browser-local marker', () => {
    mockLifecycle.mockReturnValue({
      context: { data: { room: { state: 'READY' } } },
    });

    renderGate();

    expect(screen.getByTestId('assistant')).toBeInTheDocument();
    expect(screen.queryByTestId('setup')).not.toBeInTheDocument();
  });

  it('recognizes server completion on a different browser with no local marker', () => {
    mockAuth.mockReturnValue({
      user: {
        id: 'first-time-gate-user',
        provider: 'leaf',
        leafWorkspaceSetupStatus: 'complete',
      },
    });
    mockLifecycle.mockReturnValue({ context: { data: { room: { state: 'READY' } } } });

    renderGate();

    expect(screen.getByTestId('assistant')).toBeInTheDocument();
    expect(screen.queryByTestId('setup')).not.toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
  });

  it.each([
    ['missing workspace room', null],
    ['PENDING workspace', 'PENDING'],
    ['STALE workspace', 'STALE'],
    ['REVOKED workspace', 'REVOKED'],
    ['SYNC_REQUIRED workspace', 'SYNC_REQUIRED'],
  ])('keeps a completed LEAF user on chat with a %s', (_description, state) => {
    mockAuth.mockReturnValue({
      user: {
        id: 'first-time-gate-user',
        provider: 'leaf',
        leafWorkspaceSetupStatus: 'complete',
      },
    });
    mockLifecycle.mockReturnValue({
      context: { data: state === null ? {} : { room: { state } } },
    });

    renderGate();

    expect(screen.getByTestId('assistant')).toBeInTheDocument();
    expect(screen.queryByTestId('setup')).not.toBeInTheDocument();
  });

  it('keeps the existing READY gate for a legacy account without server setup status', async () => {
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
