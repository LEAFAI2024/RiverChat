const SETUP_KEY_PREFIX = 'leaf:workspace-setup-complete:v1:';
const completedInMemory = new Set<string>();

function setupKey(accountId: string): string {
  return `${SETUP_KEY_PREFIX}${accountId}`;
}

/** This marker controls onboarding UX only; project access remains server-authorized. */
export function hasCompletedLeafWorkspaceSetup(accountId: string): boolean {
  const key = setupKey(accountId);
  if (completedInMemory.has(key)) return true;
  try {
    const completed = window.localStorage.getItem(key) === 'complete';
    if (completed) completedInMemory.add(key);
    return completed;
  } catch {
    return false;
  }
}

export function markLeafWorkspaceSetupComplete(accountId: string): void {
  const key = setupKey(accountId);
  completedInMemory.add(key);
  try {
    window.localStorage.setItem(key, 'complete');
  } catch {
    // Storage can be disabled; onboarding must not block entry or alter server authorization.
  }
}
