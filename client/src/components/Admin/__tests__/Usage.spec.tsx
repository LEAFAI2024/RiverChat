import { cleanup, render, screen } from '@testing-library/react';
import type {
  AdminUsageSnapshot,
  AdminUsageCapability,
  AdminUsageCapabilityExecution,
} from 'librechat-data-provider';
import type { ButtonHTMLAttributes, InputHTMLAttributes, LabelHTMLAttributes } from 'react';
import AdminUsage from '../Usage';

const mockUseAdminUsage = jest.fn();

jest.mock('~/data-provider/Admin', () => ({
  useAdminUsage: (...args: unknown[]) => mockUseAdminUsage(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/utils/date', () => ({
  formatDisplayDateTime: (date: Date) => date.toISOString(),
}));
jest.mock(
  '@librechat/client',
  () => {
    const React = jest.requireActual<typeof import('react')>('react');
    return {
      Button: ({
        children,
        variant: _variant,
        size: _size,
        ...props
      }: ButtonHTMLAttributes<HTMLButtonElement> & {
        variant?: string;
        size?: string;
      }) => React.createElement('button', props, children),
      Input: (props: InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props),
      Label: (props: LabelHTMLAttributes<HTMLLabelElement>) => React.createElement('label', props),
    };
  },
  { virtual: true },
);

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

function createSnapshot(): AdminUsageSnapshot {
  const module: AdminUsageCapability = {
    capabilityId: 'browser.search',
    estimatedCostUsd: 0.015,
    inputTokens: 100,
    outputTokens: 20,
    transactionRows: 2,
    unpricedRows: 0,
    operationCount: 1,
    operationAttributedCostUsd: 0.015,
    unpricedOperationCount: 0,
    averageCostPerOperationUsd: 0.015,
  };
  const unclassifiedModule: AdminUsageCapability = {
    ...module,
    capabilityId: 'unclassified',
    estimatedCostUsd: 0.01,
    transactionRows: 1,
  };
  const action: AdminUsageCapabilityExecution = {
    capabilityId: 'browser.search',
    capabilityExecutionId: 'execution-1',
    operationId: 'search',
    estimatedCostUsd: 0.015,
    inputTokens: 100,
    outputTokens: 20,
    transactionRows: 2,
    unpricedRows: 0,
  };
  const unclassifiedAction: AdminUsageCapabilityExecution = {
    ...action,
    capabilityId: 'unclassified',
    capabilityExecutionId: 'unclassified',
    operationId: 'unclassified',
    estimatedCostUsd: 0.01,
    transactionRows: 1,
  };
  const emptyAmount = {
    estimatedCostUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    transactionRows: 0,
    unpricedRows: 0,
  };

  return {
    estimatedCostUsd: 0.025,
    inputTokens: 200,
    outputTokens: 40,
    transactionRows: 3,
    unpricedRows: 0,
    tenantId: 'tenant-1',
    scope: 'tenant',
    currency: 'USD',
    period: {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-22T00:00:00.000Z',
      timeZone: 'UTC',
    },
    source: 'recorded_transactions',
    estimated: true,
    breakdowns: {
      users: [],
      models: [],
      groups: [
        {
          groupId: 'project-group-1',
          estimatedCostUsd: 0.025,
          inputTokens: 200,
          outputTokens: 40,
          transactionRows: 3,
          unpricedRows: 0,
        },
      ],
      groupsTruncated: false,
      capabilities: [module, unclassifiedModule],
      capabilitiesTruncated: false,
      executions: [action, unclassifiedAction],
      executionsTruncated: false,
      days: [],
      modelCalls: [],
      modelCallJobs: [],
      modelCallJobsPage: 0,
      modelCallJobsHasMore: false,
      unassignedToJob: emptyAmount,
      modelCallsPage: 0,
      modelCallsPageSize: 25,
      modelCallsHasMore: false,
      multiGroupScope: emptyAmount,
      unattributed: emptyAmount,
    },
  };
}

function mockResult(overrides: Record<string, unknown> = {}) {
  mockUseAdminUsage.mockReturnValue({
    data: undefined,
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: jest.fn(),
    ...overrides,
  });
}

describe('AdminUsage', () => {
  it('shows loading state', () => {
    mockResult({ isLoading: true });

    render(<AdminUsage />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_usage_loading');
  });

  it('shows module and recorded action costs, including unclassified rows', () => {
    mockResult({ data: createSnapshot() });

    render(<AdminUsage />);

    expect(screen.getByRole('region', { name: 'com_ui_usage_modules_table' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'com_ui_usage_actions_table' })).toBeInTheDocument();
    expect(screen.getAllByText('browser.search').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('search')).toBeInTheDocument();
    expect(screen.getAllByText('com_ui_usage_unclassified').length).toBeGreaterThan(0);
    expect(screen.getByText('com_ui_usage_action_attribution_note')).toBeInTheDocument();
    expect(screen.getAllByText('project-group-1')).toHaveLength(2);
    expect(mockUseAdminUsage).toHaveBeenCalledTimes(3);
  });

  it('shows a retryable failure without leaking server diagnostics', () => {
    mockResult({ error: new Error('private database details') });

    render(<AdminUsage />);

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_usage_unavailable');
    expect(screen.queryByText('private database details')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_usage_retry' })).toBeInTheDocument();
  });
});
