export { dropSupersededTenantIndexes, migrateTenantIndexes } from './tenantIndexes';
export { dropSupersededPromptGroupIndexes } from './promptGroupIndexes';
export { createMCPAuthorityLookupIndexes } from './mcpAuthorityIndexes';
export { createUsageMetricsIndexes } from './usageMetricsIndexes';
export { MCPServerNameMigrationError, backfillMCPServerNormalizedNames } from './mcpServerNames';
export { backfillSearchTokens, warnOnMissingSearchTokens } from './searchTokens';
export type { SearchTokenBackfillResult } from './searchTokens';
export {
  assertCompanyMailboxMigrationTarget,
  migrateCompanyMailboxesToRoundcube,
  type CompanyMailboxRoundcubeMigrationResult,
} from './companyMailboxRoundcube';
