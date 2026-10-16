/** Source-assigned Group roles; they are not inferred resident relationships. */
export interface CommunityContactRole {
  roleId: string;
  name: string;
}

/** PMS identity remains independent from personal WhatsApp contacts. */
export interface CommunityContact {
  source: 'pms';
  scope: 'community';
  groupId: string;
  leafUserId: string;
  legalName?: string;
  email?: string;
  phone?: string;
  roles: CommunityContactRole[];
}

export interface CommunityContactsSnapshot {
  sourceTool: 'get_users_by_group';
  groupId: string;
  sourceReadAt: string;
  sourceLimit: number;
  coverage: 'bounded_source_response';
  items: CommunityContact[];
}

/** An on-demand, bounded resident lookup for one exactly matched unit. */
export interface CommunityResidentLookup {
  groupId: string;
  houseId: string;
  unitId: string;
  sourceReadAt: string;
  sourceLimit: 50;
  coverage: 'bounded_source_response';
  items: {
    memberId: string;
    houseId: string;
    name?: string;
    phone?: string;
    isOwner: boolean;
    isTenant: boolean;
  }[];
}

/** Verified contents of an exact discovered Wiki file, not a guessed filename. */
export interface ContactProfileReference {
  source: 'wiki';
  scope: 'community';
  groupId: string;
  leafUserId: string;
  path: string;
  sourceReadAt: string;
  sha1: string;
  byteLength: number;
}

export interface ContactProfileDocument {
  reference: ContactProfileReference;
  markdown: string;
}
