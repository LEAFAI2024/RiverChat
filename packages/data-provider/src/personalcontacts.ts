/** A value with its optional label, preserved exactly as entered or confirmed. */
export interface PersonalContactPoint {
  label?: string;
  value: string;
}

export type PersonalContactSourceKind = 'manual' | 'business_card';

export interface PersonalContactSourceImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif';
}

/** Owner-private RiverChat contact. Source provenance and relationship roles are independent. */
export interface PersonalContact {
  id: string;
  displayName: string;
  organization?: string;
  jobTitle?: string;
  phones: PersonalContactPoint[];
  emails: PersonalContactPoint[];
  addresses: PersonalContactPoint[];
  websites: PersonalContactPoint[];
  sourceKind: PersonalContactSourceKind;
  sourceImage?: PersonalContactSourceImage;
  relationshipRoles: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PersonalContactCreateInput {
  displayName: string;
  organization?: string;
  jobTitle?: string;
  phones?: PersonalContactPoint[];
  emails?: PersonalContactPoint[];
  addresses?: PersonalContactPoint[];
  websites?: PersonalContactPoint[];
  sourceKind: PersonalContactSourceKind;
  relationshipRoles?: string[];
}

/** Source kind is immutable after creation; nullable scalar fields clear their saved value. */
export interface PersonalContactUpdateInput {
  displayName?: string;
  organization?: string | null;
  jobTitle?: string | null;
  phones?: PersonalContactPoint[];
  emails?: PersonalContactPoint[];
  addresses?: PersonalContactPoint[];
  websites?: PersonalContactPoint[];
  relationshipRoles?: string[];
}

export interface PersonalContactsPage {
  items: PersonalContact[];
  nextCursor: string | null;
}

export interface PersonalContactDuplicateInput {
  phones?: PersonalContactPoint[];
  emails?: PersonalContactPoint[];
}

export interface PersonalContactDuplicateMatch {
  id: string;
  displayName: string;
  organization?: string;
  matchedFields: Array<'phone' | 'email'>;
}

export interface PersonalContactDuplicateMatches {
  matches: PersonalContactDuplicateMatch[];
}
