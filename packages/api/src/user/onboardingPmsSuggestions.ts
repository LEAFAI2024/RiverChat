export interface OnboardingPmsSuggestion {
  projectId: string;
  projectName: string;
  companyName: string | null;
}

export interface OnboardingPmsQuery {
  query<Row extends object>(sql: string, values: string[]): Promise<{ rows: Row[] }>;
}

/** A match is a suggestion only; it does not establish identity or grant access. */
export async function findOnboardingPmsSuggestions(
  database: OnboardingPmsQuery,
  sourceTenantId: string,
  profile: { name: string; email: string },
): Promise<OnboardingPmsSuggestion[]> {
  const tenant = sourceTenantId.trim();
  const name = profile.name.trim();
  const email = profile.email.trim();
  if (!tenant || tenant !== sourceTenantId || !name || name.length > 200 || !email || email.length > 320 ||
      [tenant, name, email].some((value) => value.includes('\0'))) {
    throw new Error('ONBOARDING_PMS_PROFILE_INVALID');
  }
  const result = await database.query<{ project_id: string; project_name: string; company_name: string | null }>(
    `SELECT DISTINCT v.group_id AS project_id, p.source_name AS project_name,
            NULLIF(btrim(v.company_name), '') AS company_name
       FROM leaf_foundation.vendor_staff_contacts v
       JOIN leaf_foundation.projects p ON p.tenant_id=v.tenant_id AND p.group_id=v.group_id
      WHERE v.tenant_id=$1 AND v.active=true AND v.record_status='submitted'
        AND lower(btrim(v.contact_name))=lower($2) AND lower(btrim(v.email))=lower($3)
      ORDER BY project_name,project_id,company_name`,
    [tenant, name, email],
  );
  return result.rows.map((row) => ({
    projectId: row.project_id,
    projectName: row.project_name,
    companyName: row.company_name,
  }));
}

