import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type {
  AdminUsageDay,
  AdminUsageSnapshot,
  AdminUsageCapability,
  AdminUsageCapabilityExecution,
  AdminUsageModelCall,
  AdminUsageModelCallJob,
} from 'librechat-data-provider';
import type { ButtonHTMLAttributes, InputHTMLAttributes, LabelHTMLAttributes } from 'react';
import type { AdminBrowserPayloadUsageSnapshot } from '~/data-provider/Admin';
import { validateAdminUsageSnapshot } from '../../../data-provider/Admin/usage';
import AdminUsage from '../Usage';

const mockUseAdminUsage = jest.fn();
const mockUseAdminUsageProjects = jest.fn();
const mockUseUsageFxRates = jest.fn();
const mockUseAdminBrowserPayloadUsage = jest.fn();

jest.mock('~/data-provider/Admin', () => ({
  useAdminUsage: (...args: unknown[]) => mockUseAdminUsage(...args),
  useAdminUsageProjects: (...args: unknown[]) => mockUseAdminUsageProjects(...args),
  useUsageFxRates: (...args: unknown[]) => mockUseUsageFxRates(...args),
  useAdminBrowserPayloadUsage: (...args: unknown[]) => mockUseAdminBrowserPayloadUsage(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, variables?: Record<string, string | number>) => {
    if (variables?.rounds != null) return `${key}:${variables.rounds}`;
    if (variables?.currency != null) return `${key}:${variables.currency}`;
    if (variables?.[0] == null) return key;
    return `${key}:${variables[0]}`;
  },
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
  window.localStorage.clear();
});

beforeEach(() => {
  window.localStorage.setItem('admin-usage-currency', 'USD');
  mockUseUsageFxRates.mockReturnValue({
    data: { base: 'USD', date: '2026-11-29', rates: { MYR: 4.1184, SGD: 1.29, TWD: 32.974 } },
    isLoading: false,
    error: null,
  });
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
  const missingSourceModule: AdminUsageCapability = {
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
  const missingSourceAction: AdminUsageCapabilityExecution = {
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
    modelCallToolCallIds: [],
    matchedToolCallIds: [],
    toolCallAttributionStatus: 'no_tool_calls',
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
      capabilities: [module, missingSourceModule],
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
          operationCount: 1,
          transactionRowsWithoutCallId: 0,
          transactionRowsWithoutOperationId: 0,
          unpricedRowsWithoutCallId: 0,
        },
      ],
      workloadRounds: [],
      executions: [action, missingSourceAction],
      executionsTruncated: false,
      days: [],
      modelCalls: [modelCall],
      modelCallJobs: [modelCallJob],
      toolCalls: [
        {
          messageId: 'assistant-message-1',
          toolCallId: 'tool-call-1',
          name: 'onlyoffice_edit',
          mcpServerName: 'Next Office',
          status: 'completed',
          durationMs: 418,
          createdAt: '2026-11-21T10:00:00.000Z',
        },
      ],
      toolCallsHasMore: false,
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
  mockUseAdminUsageProjects.mockReturnValue({
    data: { projects: [] },
    error: null,
  });
  mockUseAdminBrowserPayloadUsage.mockReturnValue({
    data: undefined,
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: jest.fn(),
  });
}

function createBrowserPayloadSnapshot(): AdminBrowserPayloadUsageSnapshot {
  return {
    period: {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-22T00:00:00.000Z',
      timeZone: 'UTC',
    },
    totals: {
      events: 1,
      metadataPresent: 1,
      metadataMissing: 0,
      metadataInvalid: 0,
      success: 1,
      failure: 0,
      blocked: 0,
      unknown: 0,
      rawVisibleTextUtf8Bytes: { sum: 120, measuredEvents: 1 },
      rawDomHtmlUtf8Bytes: { sum: 300, measuredEvents: 1 },
      observationUtf8Bytes: { sum: 90, measuredEvents: 1 },
      toolResultUtf8Bytes: { sum: 110, measuredEvents: 1 },
      candidateCount: { sum: 8, measuredEvents: 1 },
      retainedCount: { sum: 3, measuredEvents: 1 },
      tokenCount: { sum: null, measuredEvents: 0 },
      elapsedMs: { sum: 40, measuredEvents: 1 },
      mcpCallElapsedMs: { sum: 75, measuredEvents: 1 },
    },
    events: [
      {
        eventId: 'browser-event-1',
        tenantId: 'tenant-1',
        userId: '0123456789abcdef01234567',
        capabilityHubRunId: 'job-1',
        assistantToolCallId: 'tool-call-1',
        browserCallId: 'browser-call-1',
        serverName: 'Leaf_Browser_Session',
        toolName: 'browser_snapshot',
        metadataStatus: 'present',
        variant: 'snapshot',
        rawVisibleTextUtf8Bytes: 120,
        rawDomHtmlUtf8Bytes: 300,
        observationUtf8Bytes: 90,
        toolResultUtf8Bytes: 110,
        candidateCount: 8,
        retainedCount: 3,
        tokenCount: null,
        tokenizer: null,
        tokenCountAccuracy: 'unavailable',
        elapsedMs: 40,
        mcpCallElapsedMs: 75,
        outcome: 'success',
        errorCode: null,
        recordedAt: '2026-11-21T10:01:00.000Z',
      },
    ],
    page: 0,
    pageSize: 25,
    hasMore: false,
  };
}

describe('AdminUsage', () => {
  it('defaults to MYR when there is no saved currency preference', () => {
    window.localStorage.removeItem('admin-usage-currency');
    mockResult({ data: createSnapshot() });
    render(<AdminUsage />);
    expect(screen.getByLabelText('com_ui_usage_display_currency')).toHaveValue('MYR');
  });

  it('uses MYR when the saved currency preference is invalid', () => {
    window.localStorage.setItem('admin-usage-currency', 'invalid');
    mockResult({ data: createSnapshot() });
    render(<AdminUsage />);
    expect(screen.getByLabelText('com_ui_usage_display_currency')).toHaveValue('MYR');
  });

  it('converts displayed costs when the customer selects another currency', () => {
    mockResult({ data: createSnapshot() });

    render(<AdminUsage />);

    fireEvent.change(screen.getByLabelText('com_ui_usage_display_currency'), {
      target: { value: 'MYR' },
    });

    expect(screen.getByLabelText('com_ui_usage_display_currency')).toHaveValue('MYR');
    expect(screen.getAllByText(/MYR/).length).toBeGreaterThan(0);
    expect(screen.getByText('com_ui_usage_fx_note:MYR')).toBeInTheDocument();
  });

  it('shows USD with a clear notice when reference rates are unavailable', () => {
    window.localStorage.setItem('admin-usage-currency', 'MYR');
    mockUseUsageFxRates.mockReturnValue({
      data: { base: 'USD', date: '2026-11-28', rates: { MYR: 4.1, SGD: 1.28, TWD: 32.9 } },
      isLoading: false,
      isError: true,
      error: new Error(),
    });
    mockResult({ data: createSnapshot() });

    render(<AdminUsage />);

    expect(screen.getByLabelText('com_ui_usage_display_currency')).toHaveValue('MYR');
    expect(screen.getByText('com_ui_usage_fx_unavailable')).toBeInTheDocument();
    expect(screen.getAllByText(/US\$/).length).toBeGreaterThan(0);
  });

  it('shows loading state', () => {
    mockResult({ isLoading: true });

    render(<AdminUsage />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_usage_loading');
  });

  it('shows Browser payload metrics and opens the matching model job details', () => {
    mockResult({ data: createSnapshot() });
    mockUseAdminBrowserPayloadUsage.mockReturnValue({
      data: createBrowserPayloadSnapshot(),
      error: null,
      isFetching: false,
      isLoading: false,
      refetch: jest.fn(),
    });

    render(<AdminUsage />);

    expect(screen.getByRole('tab', { name: 'com_ui_usage_workloads_tab' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_browser_payload_title' }));
    expect(
      screen.getByRole('heading', { name: 'com_ui_browser_payload_title' }),
    ).toBeInTheDocument();
    expect(screen.getByText('com_ui_browser_payload_measurement_note')).toBeInTheDocument();
    expect(screen.getByText('com_ui_browser_payload_tokens_unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_payload_view_job' }));

    expect(screen.getByRole('tab', { name: 'com_ui_usage_title' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const detailQuery = mockUseAdminUsage.mock.calls
      .map(([query]) => query)
      .find((query) => query?.view === 'model_calls');
    expect(detailQuery).toMatchObject({
      capabilityHubRunId: 'job-1',
      view: 'model_calls',
    });
    expect(screen.getByRole('heading', { name: 'com_ui_usage_calls_title' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'com_ui_usage_tool_actions_title' }),
    ).toBeInTheDocument();
    expect(screen.getByText('onlyoffice_edit')).toBeInTheDocument();
    expect(screen.getByText('Next Office')).toBeInTheDocument();
    expect(screen.getByText('418 ms')).toBeInTheDocument();
    expect(screen.queryByText(/arguments|tool output/i)).not.toBeInTheDocument();
  });

  it('shows a retryable Browser payload failure without leaking server diagnostics', () => {
    const refetch = jest.fn();
    mockResult({ data: createSnapshot() });
    mockUseAdminBrowserPayloadUsage.mockReturnValue({
      data: undefined,
      error: new Error('private database details'),
      isFetching: false,
      isLoading: false,
      refetch,
    });

    render(<AdminUsage />);

    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_browser_payload_title' }));
    expect(screen.getByText('com_ui_browser_payload_unavailable')).toBeInTheDocument();
    expect(screen.queryByText('private database details')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_usage_retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('shows module and recorded action costs without unclassified rows', () => {
    mockResult({ data: createSnapshot() });

    render(<AdminUsage />);
    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_usage_title' }));

    expect(screen.getByRole('region', { name: 'com_ui_usage_modules_table' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'com_ui_usage_actions_table' })).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'com_ui_usage_source_costs_table' }),
    ).toBeInTheDocument();
    expect(screen.getByText('com_ui_usage_average_per_operation')).toBeInTheDocument();
    expect(screen.getByText('com_ui_usage_average_per_call')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'com_ui_usage_source_chart_title' }),
    ).toBeInTheDocument();
    expect(screen.getByText('agent.general')).toBeInTheDocument();
    expect(screen.getByText('agent.respond')).toBeInTheDocument();
    expect(screen.getAllByText('browser.search').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('search')).toBeInTheDocument();
    expect(screen.getAllByText('com_ui_usage_workload_source_not_recorded').length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText('com_ui_usage_action_attribution_note')).toBeInTheDocument();
    expect(screen.getAllByText('project-group-1')).toHaveLength(2);
    fireEvent.click(
      within(screen.getByRole('region', { name: 'com_ui_usage_source_costs_table' })).getByRole(
        'button',
        { name: 'com_ui_usage_view_calls' },
      ),
    );
    expect(
      screen.getByRole('heading', { name: 'com_ui_usage_source_calls_title' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('agent.general')).toHaveLength(2);
    expect(screen.getAllByText('agent.respond')).toHaveLength(2);
    expect(mockUseAdminUsage.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('does not divide priced legacy cost by only the identified model calls', () => {
    const snapshot = createSnapshot();
    snapshot.breakdowns.sourceBreakdowns[0].transactionRowsWithoutCallId = 1;
    snapshot.breakdowns.sourceBreakdowns[0].estimatedCostUsd = 0.03;
    snapshot.breakdowns.sourceBreakdowns[0].partialEstimatedCostUsd = 0.03;
    mockResult({ data: snapshot });
    render(<AdminUsage />);
    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_usage_title' }));
    const table = screen.getByRole('region', {
      name: 'com_ui_usage_source_costs_table',
    });
    const row = within(table).getByRole('row', {
      name: /agent.general agent.respond/,
    });
    expect(within(row).getByText('com_ui_usage_unknown')).toBeInTheDocument();
  });

  it('keeps unpriced source transactions visible even without model-call IDs', () => {
    const snapshot = createSnapshot();
    Object.assign(snapshot.breakdowns.sourceBreakdowns[0], {
      estimatedCostUsd: null,
      partialEstimatedCostUsd: 0,
      modelCalls: 0,
      unpricedRows: 2,
      transactionRowsWithoutCallId: 2,
      unpricedRowsWithoutCallId: 2,
    });
    mockResult({ data: snapshot });
    render(<AdminUsage />);
    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_usage_title' }));
    const chart = screen.getByRole('region', {
      name: 'com_ui_usage_source_chart_title',
    });
    expect(within(chart).getByText('agent.general · agent.respond')).toBeInTheDocument();
    expect(within(chart).queryByText('com_ui_usage_no_recorded_usage')).not.toBeInTheDocument();
    expect(within(chart).getByText(/com_ui_usage_unpriced_rows: 2/)).toBeInTheDocument();
  });

  it('cycles report tabs with arrow keys and supports Home and End', () => {
    mockResult({ data: createSnapshot() });
    render(<AdminUsage />);
    const overview = screen.getByRole('tab', { name: 'com_ui_usage_title' });
    const workloads = screen.getByRole('tab', {
      name: 'com_ui_usage_workloads_tab',
    });
    const browser = screen.getByRole('tab', {
      name: 'com_ui_browser_payload_title',
    });
    expect(workloads).toHaveAttribute('aria-selected', 'true');
    workloads.focus();
    fireEvent.keyDown(workloads, { key: 'ArrowLeft' });
    expect(overview).toHaveFocus();
    fireEvent.keyDown(overview, { key: 'ArrowRight' });
    expect(workloads).toHaveFocus();
    fireEvent.keyDown(workloads, { key: 'End' });
    expect(browser).toHaveFocus();
    expect(browser).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(browser, { key: 'Home' });
    expect(overview).toHaveFocus();
  });

  it('shows named task categories and per-round cost and token usage', () => {
    const snapshot = createSnapshot();
    snapshot.breakdowns.sourceBreakdowns[0].moduleCode = 'conversation';
    snapshot.breakdowns.sourceBreakdowns[0].actionCode = 'conversation_turn';
    snapshot.breakdowns.sourceBreakdowns.push({
      ...snapshot.breakdowns.sourceBreakdowns[0],
      moduleCode: 'email',
      actionCode: 'email.search',
      estimatedCostUsd: 0.01,
      partialEstimatedCostUsd: 0.01,
      inputTokens: 50,
      outputTokens: 10,
      transactionRows: 1,
      modelCalls: 1,
      operationCount: 1,
    });
    snapshot.breakdowns.workloadRounds.push(
      {
        workType: 'conversation',
        taskRounds: 1,
        browserInvolvedRounds: 0,
        estimatedCostUsd: 0.015,
        partialEstimatedCostUsd: 0.015,
        inputTokens: 100,
        outputTokens: 20,
        unpricedModelCalls: 0,
      },
      {
        workType: 'email',
        taskRounds: 1,
        browserInvolvedRounds: 1,
        estimatedCostUsd: 0.01,
        partialEstimatedCostUsd: 0.01,
        inputTokens: 50,
        outputTokens: 10,
        unpricedModelCalls: 0,
      },
    );
    snapshot.breakdowns.sourceBreakdowns.push({
      ...snapshot.breakdowns.sourceBreakdowns[0],
      moduleCode: 'tasks',
      actionCode: 'work_order',
      estimatedCostUsd: 0.025,
      partialEstimatedCostUsd: 0.025,
      transactionRows: 1,
      modelCalls: 1,
    });
    snapshot.breakdowns.workloadRounds.push({
      workType: 'tasks',
      taskRounds: 1,
      browserInvolvedRounds: 0,
      estimatedCostUsd: 0.025,
      partialEstimatedCostUsd: 0.025,
      inputTokens: 100,
      outputTokens: 20,
      unpricedModelCalls: 0,
    });
    snapshot.estimatedCostUsd = 0.05;
    snapshot.partialEstimatedCostUsd = 0.05;
    mockResult({ data: snapshot });
    render(<AdminUsage />);

    expect(screen.getByRole('tab', { name: 'com_ui_usage_workloads_tab' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const table = screen.getByRole('region', {
      name: 'com_ui_usage_workloads_table',
    });
    expect(within(table).getAllByRole('row')).toHaveLength(30);
    const conversationRow = within(table).getByRole('row', {
      name: /com_ui_usage_workload_conversation/,
    });
    expect(within(conversationRow).getAllByText(/0\.015/)).toHaveLength(2);
    expect(within(conversationRow).getAllByText('100 / 20')).toHaveLength(2);
    expect(
      within(table).getByRole('columnheader', {
        name: 'com_ui_usage_task_rounds',
      }),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole('columnheader', { name: 'com_ui_usage_tokens' }),
    ).toBeInTheDocument();
    expect(screen.getByText('com_ui_usage_workload_total_tokens')).toBeInTheDocument();
    expect(screen.getByText('com_ui_usage_workload_total_cost')).toBeInTheDocument();
    expect(screen.getByText('com_ui_usage_workload_total_rounds')).toBeInTheDocument();
    const browserRoundsLabel = screen.getByText('com_ui_usage_browser_involved_rounds_label');
    const browserRoundsCard = browserRoundsLabel.parentElement;
    expect(browserRoundsCard).toHaveTextContent('1');
    expect(browserRoundsCard).toHaveTextContent('com_ui_usage_browser_involved_rounds_note');
    const totalRow = within(table).getByRole('row', { name: /com_ui_usage_total/ });
    expect(totalRow).toHaveTextContent('US$0.050');
    expect(totalRow).toHaveTextContent('3');
    expect(totalRow).toHaveTextContent('250 / 50');
    expect(within(conversationRow).getAllByText('100 / 20')).toHaveLength(2);
    const tasksRow = within(table).getByRole('row', {
      name: /com_ui_usage_workload_tasks/,
    });
    const browserRow = within(table).getByRole('row', {
      name: /com_ui_usage_workload_browser/,
    });
    expect(browserRow).toHaveTextContent('com_ui_usage_no_recorded_usage');
    expect(
      within(table).getByRole('row', { name: /com_ui_usage_workload_messaging/ }),
    ).toHaveTextContent('com_ui_usage_no_recorded_usage');
    expect(
      within(table).getByRole('row', { name: /com_ui_usage_workload_source_not_recorded/ }),
    ).toHaveTextContent('com_ui_usage_no_recorded_usage');
    expect(tasksRow).toHaveTextContent('US$0.025');
    expect(tasksRow).toHaveTextContent('1');
    expect(tasksRow).toHaveTextContent('100 / 20');
    const emailRow = within(table).getByRole('row', {
      name: /com_ui_usage_workload_email/,
    });
    expect(emailRow).toHaveTextContent('US$0.010');
    expect(emailRow).toHaveTextContent('1');
    expect(within(table).queryByText(/unclassified|Not categorized yet/i)).not.toBeInTheDocument();
    expect(within(table).queryByText(/legacy records/i)).not.toBeInTheDocument();
  });

  it('shows daily total cost bars and offers zero-usage projects in the filter', () => {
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
      data: {
        projects: [
          { groupId: 'project-group-1', name: 'Hillcrest' },
          { groupId: 'project-group-2', name: 'Native Biology' },
        ],
      },
      error: null,
    });

    render(<AdminUsage />);

    expect(screen.getByRole('option', { name: 'Hillcrest (project-group-1)' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Native Biology (project-group-2)' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_usage_quick_range_7' }));
    const chart = screen.getByRole('img', { name: 'com_ui_usage_daily_cost_chart' });
    expect(chart.querySelectorAll('rect')).toHaveLength(7);
    expect(chart.textContent).toContain('US$0.020');
    expect(chart.textContent).toContain('US$0.000');
    expect(chart.querySelectorAll('circle')).toHaveLength(0);
    expect(chart.querySelectorAll('polyline')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('com_ui_usage_project_filter'), {
      target: { value: 'project-group-2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_usage_apply' }));
    expect(
      mockUseAdminUsage.mock.calls.some(([query]) => query?.groupId === 'project-group-2'),
    ).toBe(true);
  });

  it('applies 7, 30, and 90 UTC day presets immediately', () => {
    mockResult({ data: createSnapshot() });
    render(<AdminUsage />);
    const to = new Date().toISOString().slice(0, 10);
    const fromFor = (dayCount: number) => {
      const start = new Date(`${to}T00:00:00.000Z`);
      start.setUTCDate(start.getUTCDate() - dayCount + 1);
      return start.toISOString().slice(0, 10);
    };

    for (const dayCount of [7, 30, 90]) {
      fireEvent.click(screen.getByRole('button', { name: `com_ui_usage_quick_range_${dayCount}` }));
      expect(screen.getByLabelText('com_ui_usage_from')).toHaveValue(fromFor(dayCount));
      expect(screen.getByLabelText('com_ui_usage_to')).toHaveValue(to);
      expect(
        screen.getByRole('button', { name: `com_ui_usage_quick_range_${dayCount}` }),
      ).toHaveAttribute('aria-pressed', 'true');
      const chart = screen.getByRole('img', { name: 'com_ui_usage_daily_cost_chart' });
      expect(chart).toHaveAttribute('viewBox', '0 0 900 220');
      expect(chart).toHaveClass('w-full');
      expect(chart).not.toHaveClass('min-w-[640px]');
    }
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

  it('does not show the project directory warning while usage is still loading', () => {
    mockResult({ isLoading: true });
    mockUseAdminUsageProjects.mockReturnValue({
      data: undefined,
      error: new Error('private directory details'),
    });

    render(<AdminUsage />);

    expect(screen.getByRole('status')).toHaveTextContent('com_ui_usage_loading');
    expect(screen.queryByText('com_ui_usage_projects_unavailable')).not.toBeInTheDocument();
  });

  it('shows the priced portion and missing-row count when usage is incomplete', () => {
    const snapshot = createSnapshot();
    snapshot.estimatedCostUsd = null;
    snapshot.unpricedRows = 1;
    snapshot.breakdowns.capabilities[0].estimatedCostUsd = null;
    snapshot.breakdowns.capabilities[0].partialEstimatedCostUsd = 0.015;
    snapshot.breakdowns.capabilities[0].unpricedRows = 1;
    mockResult({ data: snapshot });

    render(<AdminUsage />);

    expect(screen.getAllByText(/com_ui_usage_partial:/).length).toBeGreaterThan(0);
    expect(screen.getByText('com_ui_usage_cost_incomplete_detail')).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('tab', { name: 'com_ui_usage_title' }));

    const viewButtons = screen.getAllByRole('button', {
      name: 'com_ui_usage_view_calls',
    });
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
    expect(screen.getByText('com_ui_usage_tool_actions_unavailable')).toBeInTheDocument();
  });

  it('shows a retryable failure without leaking server diagnostics', () => {
    mockResult({ error: new Error('private database details') });

    render(<AdminUsage />);

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_usage_unavailable');
    expect(screen.queryByText('private database details')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_usage_retry' })).toBeInTheDocument();
  });
});
