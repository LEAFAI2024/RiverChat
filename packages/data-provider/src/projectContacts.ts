export interface ProjectInvitee {
  /** Verified native LEAF user id. */
  userId: string;
  displayName: string;
  email?: string;
}

export interface ProjectInviteePage {
  groupId: string;
  items: ProjectInvitee[];
  coverage: 'complete' | 'partial';
  hasMore: boolean;
  nextCursor: string | null;
}
