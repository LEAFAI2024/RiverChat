export interface OrganizationMembership {
  companyId: string;
  userId: string;
  relationship: 'affiliated' | 'employee' | 'contractor' | 'representative' | 'member' | 'other';
  title: string | null;
  active: boolean;
  revision: number;
}

export interface OrganizationMemberDirectoryEntry extends OrganizationMembership {
  user: { name: string | null; email: string | null } | null;
}

export interface OrganizationMembersResponse {
  companyId: string;
  members: OrganizationMemberDirectoryEntry[];
}

export interface OrganizationMembershipChange {
  relationship: OrganizationMembership['relationship'];
  title: string | null;
  active: boolean;
  expectedRevision: number;
  expectedPolicyRevision: number;
  operationId: string;
  reason: string;
}
