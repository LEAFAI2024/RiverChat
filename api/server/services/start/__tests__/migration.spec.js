const mockWarnOnMissingSearchTokens = jest.fn();
const mockCreateUsageMetricsIndexes = jest.fn();
const mockCheckAgentPermissionsMigration = jest.fn();
const mockCheckPromptPermissionsMigration = jest.fn();

jest.mock('@librechat/data-schemas', () => ({
  createUsageMetricsIndexes: (...args) => mockCreateUsageMetricsIndexes(...args),
  logger: { error: jest.fn() },
  warnOnMissingSearchTokens: (...args) => mockWarnOnMissingSearchTokens(...args),
}));
jest.mock('@librechat/api', () => ({
  logAgentMigrationWarning: jest.fn(),
  logPromptMigrationWarning: jest.fn(),
  checkAgentPermissionsMigration: (...args) => mockCheckAgentPermissionsMigration(...args),
  checkPromptPermissionsMigration: (...args) => mockCheckPromptPermissionsMigration(...args),
}));
jest.mock('~/models', () => ({ findRoleByIdentifier: jest.fn() }));

const { checkMigrations } = require('../migration');

describe('checkMigrations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('starts the search token probe while the permission checks are still running', async () => {
    let finishAgentCheck;
    mockCheckAgentPermissionsMigration.mockReturnValue(
      new Promise((resolve) => {
        finishAgentCheck = resolve;
      }),
    );
    mockCheckPromptPermissionsMigration.mockResolvedValue({});
    mockWarnOnMissingSearchTokens.mockResolvedValue(undefined);
    mockCreateUsageMetricsIndexes.mockResolvedValue('usage_metrics_date_range');

    const done = checkMigrations();
    expect(mockWarnOnMissingSearchTokens).toHaveBeenCalledTimes(1);

    finishAgentCheck({});
    await done;
    expect(mockCheckPromptPermissionsMigration).toHaveBeenCalledTimes(1);
    expect(mockCreateUsageMetricsIndexes).toHaveBeenCalledTimes(1);
  });

  it('does not block server startup on the usage metrics index build', async () => {
    let finishIndexBuild;
    mockCheckAgentPermissionsMigration.mockResolvedValue({});
    mockCheckPromptPermissionsMigration.mockResolvedValue({});
    mockWarnOnMissingSearchTokens.mockResolvedValue(undefined);
    mockCreateUsageMetricsIndexes.mockReturnValue(
      new Promise((resolve) => {
        finishIndexBuild = resolve;
      }),
    );

    await expect(checkMigrations()).resolves.toBeUndefined();
    finishIndexBuild('usage_metrics_date_range');
  });

  it('logs an index failure without blocking server startup', async () => {
    const failure = new Error('index build failed');
    mockCheckAgentPermissionsMigration.mockResolvedValue({});
    mockCheckPromptPermissionsMigration.mockResolvedValue({});
    mockWarnOnMissingSearchTokens.mockResolvedValue(undefined);
    mockCreateUsageMetricsIndexes.mockRejectedValue(failure);

    await expect(checkMigrations()).resolves.toBeUndefined();
    const { logger } = require('@librechat/data-schemas');
    expect(logger.error).toHaveBeenCalledWith('Failed to create usage metrics indexes:', failure);
  });
});
