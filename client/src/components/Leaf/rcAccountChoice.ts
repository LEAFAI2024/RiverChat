/** Provisional UI boundary for the isolated RC selection trial. */
export type RcAccount = {
  id: string;
  projectId: string;
  projectName: string | null;
  version: number;
};

export type RcSession = { accountId: string; generation: number };
export type RcSelection = {
  rcId: string;
  assignmentVersion: number;
  session: RcSession;
};

export type RcSelectionState =
  | { status: 'ready'; accounts: readonly RcAccount[]; session: RcSession }
  | {
      status:
        | 'loading'
        | 'unauthenticated'
        | 'forbidden'
        | 'unavailable'
        | 'conflict'
        | 'syncRequired'
        | 'invalid';
    };

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

export function parseRcAccountsResponse(
  httpStatus: number,
  body: unknown,
  session: RcSession,
): RcSelectionState {
  if (httpStatus === 401) return { status: 'unauthenticated' };
  if (httpStatus === 403) return { status: 'forbidden' };
  if (httpStatus === 409) return { status: 'conflict' };
  if (httpStatus !== 200 || typeof body !== 'object' || body === null) {
    return { status: 'unavailable' };
  }
  if (
    !validId(session.accountId) ||
    !Number.isSafeInteger(session.generation) ||
    session.generation < 0
  )
    return { status: 'unavailable' };
  const response = body as { ok?: unknown; value?: unknown };
  if (response.ok !== true || !Array.isArray(response.value)) return { status: 'unavailable' };
  const accounts: RcAccount[] = [];
  const ids = new Set<string>();
  for (const item of response.value) {
    if (typeof item !== 'object' || item === null) return { status: 'unavailable' };
    const account = item as Record<string, unknown>;
    if (
      !validId(account.id) ||
      ids.has(account.id) ||
      !validId(account.projectId) ||
      !(account.projectName === null || typeof account.projectName === 'string') ||
      typeof account.version !== 'number' ||
      !Number.isSafeInteger(account.version) ||
      account.version < 0
    ) {
      return { status: 'unavailable' };
    }
    ids.add(account.id);
    accounts.push({
      id: account.id,
      projectId: account.projectId,
      projectName: account.projectName,
      version: account.version,
    });
  }
  return { status: 'ready', accounts, session: { ...session } };
}

export function rcAccountLabel(
  account: RcAccount,
  accounts: readonly RcAccount[] = [account],
): string {
  const projectName = account.projectName?.trim();
  const displayName = projectName || `Project ${unnamedProjectNumber(account, accounts)}`;
  const matching = accounts
    .filter((candidate) =>
      projectName
        ? candidate.projectName?.trim() === projectName
        : !candidate.projectName?.trim() && candidate.projectId === account.projectId,
    )
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matching.length <= 1) return displayName;
  const accountNumber = matching.findIndex((candidate) => candidate.id === account.id) + 1;
  return `${displayName} · Account ${accountNumber}`;
}

function unnamedProjectNumber(account: RcAccount, accounts: readonly RcAccount[]): number {
  const projectIds = [
    ...new Set(
      accounts
        .filter((candidate) => !candidate.projectName?.trim())
        .map((candidate) => candidate.projectId),
    ),
  ].sort((left, right) => left.localeCompare(right));
  return projectIds.indexOf(account.projectId) + 1;
}

/** Resolve only an entry from the current authorized list; never invent a version. */
export function resolveRcChoice(state: RcSelectionState, id: string): RcAccount | undefined {
  if (state.status !== 'ready' || !id) return undefined;
  const matches = state.accounts.filter((account) => account.id === id);
  if (matches.length !== 1) return undefined;
  const account = matches[0];
  if (
    !validId(account.id) ||
    !validId(account.projectId) ||
    !Number.isSafeInteger(account.version) ||
    account.version < 0
  ) {
    return undefined;
  }
  return account;
}

export function isRcSelectionValid(
  state: RcSelectionState,
  selection: RcSelection | null,
  currentSession: RcSession | null,
): boolean {
  if (
    !selection ||
    !currentSession ||
    !validId(currentSession.accountId) ||
    !Number.isSafeInteger(currentSession.generation) ||
    currentSession.generation < 0 ||
    selection.session.accountId !== currentSession.accountId ||
    selection.session.generation !== currentSession.generation ||
    state.status !== 'ready' ||
    state.session.accountId !== currentSession.accountId ||
    state.session.generation !== currentSession.generation
  )
    return false;
  const account = resolveRcChoice(state, selection.rcId);
  return account !== undefined && account.version === selection.assignmentVersion;
}
