import { FoundationError } from '../foundation/types';

const groupIdPattern = /^[1-9]\d*$/;

export const companyDataQueryCapabilityId = 'rc.wiki.company-data.query';

interface CapabilityColumn {
  name: string;
  type: 'INTEGER' | 'TEXT';
  nullable: boolean;
  meaning?: string;
}

interface CapabilityTable {
  name: string;
  columns: readonly CapabilityColumn[];
}

const companyDataTables: readonly CapabilityTable[] = [
  {
    name: 'application_form_catalog',
    columns: [
      { name: 'group_id', type: 'TEXT', nullable: false },
      { name: 'form_group_id', type: 'TEXT', nullable: true },
      { name: 'thread_id', type: 'TEXT', nullable: false },
      { name: 'form_id', type: 'TEXT', nullable: false },
      { name: 'title', type: 'TEXT', nullable: false },
      { name: 'submission_count', type: 'INTEGER', nullable: false },
      { name: 'source_read_at', type: 'TEXT', nullable: false },
      { name: 'schema_json', type: 'TEXT', nullable: false },
    ],
  },
  {
    name: 'application_form_definitions',
    columns: [
      { name: 'group_id', type: 'TEXT', nullable: false },
      { name: 'form_group_id', type: 'TEXT', nullable: true },
      { name: 'thread_id', type: 'TEXT', nullable: false },
      { name: 'form_id', type: 'TEXT', nullable: false },
      { name: 'title', type: 'TEXT', nullable: false },
      { name: 'form_kind', type: 'TEXT', nullable: false },
      { name: 'submission_count', type: 'INTEGER', nullable: false },
      { name: 'source_read_at', type: 'TEXT', nullable: false },
      { name: 'schema_json', type: 'TEXT', nullable: false },
    ],
  },
  {
    name: 'application_form_submissions',
    columns: [
      { name: 'group_id', type: 'TEXT', nullable: false },
      { name: 'form_group_id', type: 'TEXT', nullable: true },
      { name: 'thread_id', type: 'TEXT', nullable: false },
      { name: 'form_id', type: 'TEXT', nullable: false },
      { name: 'submission_id', type: 'TEXT', nullable: false },
      { name: 'form_title', type: 'TEXT', nullable: false },
      { name: 'form_kind', type: 'TEXT', nullable: false },
      { name: 'submitted_at', type: 'TEXT', nullable: false },
      { name: 'source', type: 'TEXT', nullable: true },
      { name: 'platform', type: 'TEXT', nullable: true },
      { name: 'record_status', type: 'TEXT', nullable: false },
      { name: 'source_read_at', type: 'TEXT', nullable: false },
      { name: 'data_json', type: 'TEXT', nullable: false },
    ],
  },
  {
    name: 'company_profiles',
    columns: [
      { name: 'group_id', type: 'TEXT', nullable: false },
      { name: 'form_group_id', type: 'TEXT', nullable: true },
      { name: 'thread_id', type: 'TEXT', nullable: false },
      { name: 'form_id', type: 'TEXT', nullable: false },
      { name: 'submission_id', type: 'TEXT', nullable: false },
      { name: 'form_title', type: 'TEXT', nullable: false },
      { name: 'submitted_at', type: 'TEXT', nullable: false },
      { name: 'source', type: 'TEXT', nullable: true },
      { name: 'platform', type: 'TEXT', nullable: true },
      { name: 'source_read_at', type: 'TEXT', nullable: false },
      { name: 'profile_json', type: 'TEXT', nullable: false },
    ],
  },
  {
    name: 'vendor_contacts',
    columns: [
      { name: 'group_id', type: 'TEXT', nullable: false },
      { name: 'form_group_id', type: 'TEXT', nullable: true },
      { name: 'thread_id', type: 'TEXT', nullable: false },
      { name: 'form_id', type: 'TEXT', nullable: false },
      { name: 'submission_id', type: 'TEXT', nullable: false },
      { name: 'form_title', type: 'TEXT', nullable: false },
      { name: 'submitted_at', type: 'TEXT', nullable: false },
      { name: 'source', type: 'TEXT', nullable: true },
      { name: 'platform', type: 'TEXT', nullable: true },
      { name: 'source_read_at', type: 'TEXT', nullable: false },
      { name: 'contact_json', type: 'TEXT', nullable: false },
    ],
  },
];

export interface CompanyDataCapability {
  id: typeof companyDataQueryCapabilityId;
  revision: 1;
  source: 'authorized_group_company_data_snapshot';
  query: {
    tool: 'leaf_query_local_work_sql';
    groupId: string;
    sources: ['company_data'];
  };
  tables: readonly CapabilityTable[];
  access: {
    permission: 'LEAF_WIKI READ';
    scope: 'selected_group';
    refreshByDefault: false;
  };
}

export type CompanyDataReadAuthorization = (groupId: string) => Promise<void>;

/** Builds a Hub descriptor only after the caller revalidates this user's selected Group access. */
export function createCompanyDataCapabilityResolver(authorizeRead: CompanyDataReadAuthorization) {
  return async (groupId: string): Promise<CompanyDataCapability> => {
    if (!groupIdPattern.test(groupId) || !Number.isSafeInteger(Number(groupId))) {
      throw new FoundationError('INVALID_WIKI_GROUP');
    }
    await authorizeRead(groupId);
    return {
      id: companyDataQueryCapabilityId,
      revision: 1,
      source: 'authorized_group_company_data_snapshot',
      query: {
        tool: 'leaf_query_local_work_sql',
        groupId,
        sources: ['company_data'],
      },
      tables: companyDataTables,
      access: {
        permission: 'LEAF_WIKI READ',
        scope: 'selected_group',
        refreshByDefault: false,
      },
    };
  };
}
