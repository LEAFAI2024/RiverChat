export interface CompanyMailboxGrant {
  groupId: string;
  userIds: string[];
}

export interface CompanyMailboxGrantEvent {
  groupId: string;
  addedUserIds: string[];
  removedUserIds: string[];
  changedBy: string;
  reason: string;
  occurredAt: string;
}

export interface CompanyMailboxSummary {
  id: string;
  displayName: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  authUsername: string;
  credentialPresent: boolean;
  grants: CompanyMailboxGrant[];
  grantHistory: CompanyMailboxGrantEvent[];
  active: boolean;
  revision: number;
}

export type CompanyMailboxInput = Omit<
  CompanyMailboxSummary,
  'id' | 'credentialPresent' | 'grantHistory' | 'active' | 'revision'
> & { authSecret: string; reason: string };

export type CompanyMailboxUpdate = Partial<Omit<CompanyMailboxInput, 'reason'>> & {
  active?: boolean;
  expectedRevision: number;
  reason: string;
};

export interface AdminGroupSummary {
  id: string;
  name: string;
}

export interface AdminGroupMember {
  userId: string;
  name: string;
  email: string;
}

export interface AdminGroupPage {
  groups: AdminGroupSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminGroupMemberPage {
  members: AdminGroupMember[];
  total: number;
  limit: number;
  offset: number;
}
