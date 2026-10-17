export type RefreshReason =
  'login' | 'open' | 'foreground' | 'daily' | 'manual' | 'reconnect' | 'high-risk';
export type Capability = 'read' | 'analyze' | 'draft' | 'submit' | 'approve' | 'execute';

export interface AuthContext {
  tenantId: string;
  riverUserId: string;
  leafUserId: string;
  sessionId: string;
}

/** Server-only fencing evidence for an authoritative identity synchronization. */
export interface IdentityFence {
  generation: string;
  assertActive: () => void;
}

export interface Membership {
  groupId: string;
  name: string;
  roles: string[];
}

/** Authenticated profile data from the trusted Login Bridge, never request-body identity fields. */
export interface VerifiedIdentity {
  leafUserId: string;
  email: string;
  name: string;
  /** Human-facing name from the authenticated LEAF profile, when available. */
  displayName?: string;
  /**
   * Omitted when login authenticated the profile but did not refresh memberships.
   * An empty array is authoritative only when returned by a verified membership read.
   */
  memberships?: Membership[];
}

/** Identity returned only after user/view and user/group both verify successfully. */
export interface MembershipVerifiedIdentity extends VerifiedIdentity {
  memberships: Membership[];
}

export interface PermissionRequest {
  moduleCode: string;
  featureCode?: string;
  capability: Capability;
}

export interface ScopeRequest {
  type: 'single' | 'all-group';
  groupIds: string[];
  permission: PermissionRequest;
}

export interface RoomRequest {
  type: 'single' | 'all-group';
  groupIds: string[];
}

export type SqlValue = string | number | boolean | Date | null | string[];
export interface SqlConnection {
  query<Row extends object = object>(
    sql: string,
    values?: SqlValue[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(): void;
}
export interface SqlPool {
  connect(): Promise<SqlConnection>;
}

export class FoundationError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'FoundationError';
  }
}

export function requireId(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 256) {
    throw new FoundationError('INVALID_ID');
  }
  return value;
}

export function validateContext(context: AuthContext): void {
  for (const value of Object.values(context)) {
    requireId(value);
  }
  if (!context.tenantId || !context.riverUserId || !context.leafUserId || !context.sessionId) {
    throw new FoundationError('INVALID_CONTEXT');
  }
}
