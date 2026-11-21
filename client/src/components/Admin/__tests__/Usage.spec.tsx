import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  AdminUsageDay,
  AdminUsageSnapshot,
  AdminUsageCapability,
  AdminUsageCapabilityExecution,
  AdminUsageModelCall,
  AdminUsageModelCallJob,
} from 'librechat-data-provider';
import type { ButtonHTMLAttributes, InputHTMLAttributes, LabelHTMLAttributes } from 'react';
import { validateAdminUsageSnapshot } from '../../../data-provider/Admin/usage';
import AdminUsage from '../Usage';

const mockUseAdminUsage = jest.fn();
const mockUseAdminUsageProjects = jest.fn();

jest.mock('~/data-provider/Admin', () => ({
  useAdminUsage: (...args: unknown[]) => mockUseAdminUsage(...args),
  useAdminUsageProjects: (...args: unknown[]) => mockUseAdminUsageProjects(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, variables?: Record<string, string | number>) =>
    variables?.[0] == null ? key : `${key}:${variables[0]}`,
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
    partialEstimatedCostUsd: 0.015,
    inputTokens: 100,
    outputTokens: 20,
    transactionRows: 2,
    unpricedRows: 0,
    operationCount: 1,
    operationAttributedCostUsd: 0.015,
    partialOperationAttributedCostUsd: 0.015,
    unpricedOperationCount: 0,
    averageCostPerOperationUsd: 0.015,
  };
  const unclassifiedModule: AdminUsageCapability = {
    ...module,
    capabilityId: 'unclassified',
    estimatedCostUsd: 0.01,
    partialEstimatedCostUsd: 0.01,
    transactionRows: 1,
  };
  const action: AdminUsageCapabilityExecution = {
    capabilityId: 'browser.search',
    capabilityExecutionId: 'execution-1',
    operationId: 'search',
    estimatedCostUsd: 0.015,
    partialEstimatedCostUsd: 0.015,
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
    partialEstimatedCostUsd: 0.01,
    transactionRows: 1,
  };
  const emptyAmount = {
    estimatedCostUsd: 0,
    partialEstimatedCostUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    transactionRows: 0,
    unpricedRows: 0,
  };
  const modelCall: AdminUsageModelCall = {
    tenantId: 'tenant-1',
    tenantIdMissing: false,
    userId: '0123456789abcdef01234567',
    clientRequestId: 'request-1',
    capabilityHubRunId: 'job-1',
    modelCallRunId: 'call-1',
    modelCallSeq: 0,
    provider: 'openai',
    usageType: 'message',
    moduleCode: 'agent.general',
    actionCode: 'agent.respond',
    model: 'gpt-6.1-luna',
    conversationId: 'conversation-1',
    createdAt: '2026-11-21T10:00:00.000Z',
    inputTokens: 100,
    outputTokens: 20,
    estimatedCostUsd: 0.015,
    costBasis: 'configured_rate_estimate',
    attributionConflict: false,
  };
  const modelCallJob: AdminUsageModelCallJob = {
    tenantId: 'tenant-1',
    tenantIdMissing: false,
    userId: '0123456789abcdef01234567',
    capabilityHubRunId: 'job-1',
    jobAttributionConflict: false,
    conversationId: 'conversation-1',
    modelCallCount: 1,
    inputTokens: 100,
    outputTokens: 20,
    partialEstimatedCostUsd: 0.015,
    estimatedCostUsd: 0.015,
    unpricedCalls: 0,
    latestCallAt: '2026-11-21T10:00:00.000Z',
  };

  return {
    estimatedCostUsd: 0.025,
    partialEstimatedCostUsd: 0.025,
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
          partialEstimatedCostUsd: 0.025,
          inputTokens: 200,
          outputTokens: 40,
          transactionRows: 3,
          unpricedRows: 0,
        },
      ],
      groupsTruncated: false,
      capabilities: [module, unclassifiedModule],
      capabilitiesTruncated: false,
      sourceBreakdowns: [
        {
          moduleCode: 'agent.general',
          actionCode: 'agent.respond',
          estimatedCostUsd: 0.015,
          partialEstimatedCostUsd: 0.015,
          inputTokens: 100,
          outputTokens: 20,
          transactionRows: 2,
          unpricedRows: 0,
          modelCalls: 1,
          unpricedModelCalls: 0,
          transactionRowsWithoutCallId: 0,
          unpricedRowsWithoutCallId: 0,
        },
      ],
      executions: [action, unclassifiedAction],
      executionsTruncated: false,
      days: [],
      modelCalls: [modelCall],
      modelCallJobs: [modelCallJob],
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
  mockUseAdminUsageProjects.mockReturnValue({ data: { projects: [] }, error: null });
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
    expect(
      screen.getByRole('region', { name: 'com_ui_usage_source_costs_table' }),
    ).toBeInTheDocument();
    expect(screen.getByText('agent.general')).toBeInTheDocument();
    expect(screen.getByText('agent.respond')).toBeInTheDocument();
    expect(screen.getAllByText('browser.search').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('search')).toBeInTheDocument();
    expect(screen.getAllByText('com_ui_usage_unclassified').length).toBeGreaterThan(0);
    expect(screen.getByText('com_ui_usage_action_attribution_note')).toBeInTheDocument();
    expect(screen.getAllByText('project-group-1')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_usage_view_calls' }));
    expect(screen.getAllByText('com_ui_usage_calls_title').length).toBeGreaterThan(0);
    expect(screen.getAllByText('agent.general')).toHaveLength(2);
    expect(screen.getAllByText('agent.respond')).toHaveLength(2);
    expect(mockUseAdminUsage.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('shows project names and leaves unknown daily cost dates as chart gaps', () => {
    const snapshot = createSnapshot();
    const today = new Date();
    const date = (daysAgo: number) => {
      const value = new Date(today);
      value.setUTCDate(value.getUTCDate() - daysAgo);
      return value.toISOString().slice(0, 10);
    };
    const day: AdminUsageDay = {
      date: date(0),
      estimatedCostUsd: 0.02,
      partialEstimatedCostUsd: 0.02,
      inputTokens: 50,
      outputTokens: 10,
      transactionRows: 1,
      unpricedRows: 0,
      conversationsWithRecordedCost: 1,
      conversationsWithRecordedTokenUsage: 1,
      conversationAttributedCostUsd: 0.02,
      partialConversationAttributedCostUsd: 0.02,
      unpricedConversationRows: 0,
      averageCostPerConversationUsd: 0.02,
    };
    snapshot.breakdowns.days = [
      day,
      { ...day, date: date(2), averageCostPerConversationUsd: 0.04 },
    ];
    mockResult({ data: snapshot });
    mockUseAdminUsageProjects.mockReturnValue({
      data: { projects: [{ groupId: 'project-group-1', name: 'Hillcrest' }] },
      error: null,
    });

    render(<AdminUsage />);

    expect(screen.getByRole('option', { name: 'Hillcrest (project-group-1)' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Hillcrest project-group-1/ })).toBeInTheDocument();
    const chart = screen.getByRole('img', { name: 'com_ui_usage_daily_chart' });
    expect(chart.querySelectorAll('circle')).toHaveLength(2);
    expect(chart.querySelectorAll('polyline')).toHaveLength(0);
  });

  it('shows a project directory failure while retaining group IDs', () => {
    mockResult({ data: createSnapshot() });
    mockUseAdminUsageProjects.mockReturnValue({
      data: undefined,
      error: new Error('private directory details'),
    });

    render(<AdminUsage />);

    expect(screen.getByText('com_ui_usage_projects_unavailable')).toBeInTheDocument();
    expect(screen.getAllByText('project-group-1')).toHaveLength(2);
    expect(screen.queryByText('private directory details')).not.toBeInTheDocument();
  });

  it('shows unknown totals with the known partial amount when rows are unpriced', () => {
    const snapshot = createSnapshot();
    snapshot.estimatedCostUsd = null;
    snapshot.unpricedRows = 1;
    snapshot.breakdowns.capabilities[0].estimatedCostUsd = null;
    snapshot.breakdowns.capabilities[0].partialEstimatedCostUsd = 0.015;
    snapshot.breakdowns.capabilities[0].unpricedRows = 1;
    mockResult({ data: snapshot });

    render(<AdminUsage />);

    expect(
      screen.getAllByText(/com_ui_usage_unknown \(com_ui_usage_partial:/).length,
    ).toBeGreaterThan(0);
    expect(validateAdminUsageSnapshot(snapshot)).toMatchObject({
      estimatedCostUsd: null,
      partialEstimatedCostUsd: 0.025,
    });
  });

  it('opens conflicting-job details with explicit identity and conflict filters', () => {
    const snapshot = createSnapshot();
    snapshot.breakdowns.modelCallJobs = [
      {
        ...snapshot.breakdowns.modelCallJobs[0],
        tenantId: null,
        tenantIdMissing: true,
        capabilityHubRunId: null,
        jobAttributionConflict: true,
      },
    ];
    mockResult({ data: snapshot });

    render(<AdminUsage />);

    const viewButtons = screen.getAllByRole('button', { name: 'com_ui_usage_view_calls' });
    fireEvent.click(viewButtons[viewButtons.length - 1]);

    const detailQuery = mockUseAdminUsage.mock.calls
      .map(([query]) => query)
      .find((query) => query?.view === 'model_calls');
    expect(detailQuery).toMatchObject({
      usageTenantUnscoped: true,
      usageTenantExplicitNull: false,
      unattributedJob: true,
      view: 'model_calls',
    });
    expect(detailQuery).not.toHaveProperty('capabilityHubRunId');
  });

  it('shows a retryable failure without leaking server diagnostics', () => {
    mockResult({ error: new Error('private database details') });

    render(<AdminUsage />);

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_usage_unavailable');
    expect(screen.queryByText('private database details')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_usage_retry' })).toBeInTheDocument();
  });
});
