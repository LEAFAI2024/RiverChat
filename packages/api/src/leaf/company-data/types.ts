export type CompanyFormKind = 'business_operating_hours' | 'vendor_registration';

export interface CompanyFormDefinition {
  groupId: string;
  formGroupId: string | null;
  threadId: string;
  formId: string;
  title: string;
  kind: CompanyFormKind;
  submissionCount: number;
  schemaJson: string;
  sourceReadAt: string;
}

export interface CompanyFormCatalogEntry {
  groupId: string;
  formGroupId: string | null;
  threadId: string;
  formId: string;
  title: string;
  submissionCount: number;
  schemaJson: string;
  sourceReadAt: string;
}

export interface CompanyFormSubmission {
  groupId: string;
  formGroupId: string | null;
  threadId: string;
  formId: string;
  submissionId: string;
  title: string;
  kind: CompanyFormKind;
  submittedAt: string;
  source: string | null;
  platform: string | null;
  recordStatus: 'submitted' | 'preview' | 'archived' | 'unverified';
  archivedAt: string | null;
  dataJson: string;
  sourceReadAt: string;
}

export interface CompanyFormSnapshot {
  groupId: string;
  catalog: CompanyFormCatalogEntry[];
  forms: CompanyFormDefinition[];
  submissions: CompanyFormSubmission[];
  roleRestrictedForms: Array<{ threadId: string; formId: string }>;
  sourceCompleteness: 'complete' | 'not_established';
  observedAt: string;
}

export type CompanyFormSqlRow = CompanyFormSubmission;
