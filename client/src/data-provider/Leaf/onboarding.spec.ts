import { hasCompletedLeafWorkspaceSetup, markLeafWorkspaceSetupComplete } from './onboarding';

it('keeps setup completion separate per account and persists it in this browser', () => {
  const accountId = `setup-${Date.now()}`;

  expect(hasCompletedLeafWorkspaceSetup(accountId)).toBe(false);
  markLeafWorkspaceSetupComplete(accountId);

  expect(hasCompletedLeafWorkspaceSetup(accountId)).toBe(true);
  expect(window.localStorage.getItem(`leaf:workspace-setup-complete:v1:${accountId}`)).toBe(
    'complete',
  );
  expect(hasCompletedLeafWorkspaceSetup(`${accountId}-other`)).toBe(false);
});

it('keeps the current session usable if browser storage is unavailable', () => {
  const accountId = `setup-memory-${Date.now()}`;
  const localStorage = window.localStorage;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error('storage unavailable');
      },
      setItem: () => {
        throw new Error('storage unavailable');
      },
    },
  });

  try {
    markLeafWorkspaceSetupComplete(accountId);
    expect(hasCompletedLeafWorkspaceSetup(accountId)).toBe(true);
  } finally {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorage,
    });
  }
});
