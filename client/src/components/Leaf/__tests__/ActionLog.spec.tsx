import { useLayoutEffect } from 'react';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { initReactI18next } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import type { ActionLogItem } from 'librechat-data-provider';
import translation from '~/locales/en/translation.json';
import ActionLog from '../ActionLog';

jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('../../../../../packages/data-provider/src/actionGovernance'),
  QueryKeys: jest.requireActual('../../../../../packages/data-provider/src/keys').QueryKeys,
  dataService: { getActionLog: jest.fn() },
}));

const instruction: ActionLogItem = {
  eventId: 'instruction-one',
  actionId: 'instruction:message-one',
  instructionId: 'message-one',
  sourceKind: 'message',
  contentOrigin: 'persisted_user_message',
  conversationId: 'conversation/one',
  instructionMessageId: 'message-one',
  attempt: 0,
  eventType: 'instruction',
  actor: 'human',
  actorId: 'owner-a',
  content: 'Please inspect the pump.\nKeep this exact wording. <img src=x onerror=alert(1)>',
  sourceReference: 'conversation:wrong-source',
  status: 'received',
  createdAt: '2026-10-24T12:00:00Z',
};
const completed: ActionLogItem = {
  ...instruction,
  eventId: 'completed-one',
  actionId: 'action-one',
  eventType: 'action_completed',
  actor: 'ai',
  actorId: 'work-order-tool',
  attempt: 1,
  status: 'completed',
  content: 'Work order created.',
  executionEvidence: 'Verified work order record WO-123',
  approvalStatus: 'approved',
  reportingStatus: 'pending',
};
const clients: QueryClient[] = [];
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  jest.mocked(dataService.getActionLog).mockReset();
});
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients.length = 0;
});
function show(userId: string | undefined = 'owner-a') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  clients.push(client);
  const observe = jest.fn();
  function View({ owner }: { owner: string | undefined }) {
    useLayoutEffect(() => {
      observe(document.body.textContent);
    });
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ActionLog userId={owner} />
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  const view = render(<View owner={userId} />);
  return {
    client,
    observe,
    ...view,
    changeOwner: (owner: string | undefined) => view.rerender(<View owner={owner} />),
  };
}
it('shows the exact instruction text and links only explicit persisted conversation IDs', async () => {
  jest.mocked(dataService.getActionLog).mockResolvedValue({ items: [instruction] });
  show();
  const content = await screen.findByText(/Please inspect the pump/);
  expect(content.textContent).toBe(instruction.content);
  expect(screen.getByText('Original user instruction')).toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/c/conversation%2Fone');
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByText('Not reliably scored — human review required')).toBeInTheDocument();
});
it('keeps planned, running, retrying, cancelled and unknown outcomes distinct from success', async () => {
  const events: ActionLogItem[] = [
    { ...completed, eventId: 'planned', eventType: 'action_planned', status: 'planned' },
    { ...completed, eventId: 'running', eventType: 'action_started', status: 'running' },
    {
      ...completed,
      eventId: 'retrying',
      eventType: 'action_retry',
      status: 'retrying',
      attempt: 2,
    },
    { ...completed, eventId: 'cancelled', eventType: 'action_cancelled', status: 'cancelled' },
    { ...completed, eventId: 'blocked', eventType: 'action_blocked', status: 'blocked' },
    { ...completed, eventId: 'failed', eventType: 'action_failed', status: 'failed' },
    {
      ...completed,
      eventId: 'unconfirmed',
      eventType: 'action_unconfirmed',
      status: 'unconfirmed',
    },
  ];
  jest.mocked(dataService.getActionLog).mockResolvedValue({
    items: events.map((event) => ({
      ...event,
      content: 'Recorded action attempt.',
      executionEvidence: undefined,
    })),
  });
  show();
  await screen.findByText('Planned');
  for (const state of ['Running', 'Retrying', 'Cancelled', 'Blocked', 'Failed'])
    expect(screen.getByText(state)).toBeInTheDocument();
  expect(screen.getByText('Outcome unconfirmed', { selector: 'dd' })).toBeInTheDocument();
  expect(screen.queryByText('Completed')).toBeNull();
});
it('shows actual zero scores and separates recorded outcome, approval, and reporting failure', async () => {
  const report: ActionLogItem = {
    ...completed,
    eventId: 'report',
    eventType: 'report_recorded',
    status: 'reported',
    reportedOutcome: 'completed',
    reportingStatus: 'failed',
    crs: {
      score: 0,
      threshold: 16,
      decision: 'auto_execute',
      reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
      policyVersions: [],
    },
  };
  jest.mocked(dataService.getActionLog).mockResolvedValue({ items: [report] });
  show();
  const row = await screen.findByRole('listitem');
  expect(within(row).getByText(/Score: 0/)).toBeInTheDocument();
  expect(within(row).getByText('Approved')).toBeInTheDocument();
  expect(within(row).getByText('Failed')).toBeInTheDocument();
  expect(within(row).getByText('Completed')).toBeInTheDocument();
  expect(within(row).queryByText(/notification.*sent/i)).toBeNull();
});
it('labels manual WhatsApp requests without inventing a human chat or conversation link', async () => {
  const request: ActionLogItem = {
    ...instruction,
    eventId: 'manual',
    sourceKind: 'whatsapp_request',
    contentOrigin: 'manual_request',
    conversationId: undefined,
    instructionMessageId: undefined,
    instructionId: 'client-request-1',
    accountId: 'work-phone-account',
    clientRequestId: 'client-request-1',
  };
  jest.mocked(dataService.getActionLog).mockResolvedValue({ items: [request] });
  show();
  await screen.findAllByText('Manual WhatsApp request');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByText('Original user instruction')).toBeNull();
  expect(screen.queryByText('work-phone-account')).not.toBeInTheDocument();
  expect(screen.queryByText('Source details')).not.toBeInTheDocument();
});
it('shows loading, safe read failure and retry without false empty or leaked diagnostics', async () => {
  let fail: (reason: Error) => void = () => {
    throw new Error('Read was not started');
  };
  jest.mocked(dataService.getActionLog).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  show();
  expect(screen.getByRole('status')).toBeInTheDocument();
  await act(async () => fail(new Error('PRIVATE_DATABASE_DIAGNOSTIC')));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the Action Log.');
  expect(screen.queryByText('PRIVATE_DATABASE_DIAGNOSTIC')).toBeNull();
  expect(screen.queryByText('No actions have been recorded yet.')).toBeNull();
  jest.mocked(dataService.getActionLog).mockResolvedValueOnce({ items: [] });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('No actions have been recorded yet.');
});
it('paginates a successful empty intermediate page without showing a false empty list', async () => {
  jest
    .mocked(dataService.getActionLog)
    .mockResolvedValueOnce({ items: [], nextCursor: 'next-page' })
    .mockResolvedValueOnce({ items: [completed] });
  show();
  const more = await screen.findByRole('button', { name: /more/i });
  expect(screen.queryByText('No actions have been recorded yet.')).toBeNull();
  await userEvent.click(more);
  await screen.findByText('Work order created.');
  expect(jest.mocked(dataService.getActionLog).mock.calls[1][0]).toBe('next-page');
});
it('never renders a prior user record on the first commit after an auth-owner switch', async () => {
  jest.mocked(dataService.getActionLog).mockResolvedValueOnce({ items: [instruction] });
  const view = show();
  await screen.findByText(/Please inspect the pump/);
  jest.mocked(dataService.getActionLog).mockResolvedValueOnce({
    items: [{ ...instruction, eventId: 'owner-b-instruction', content: 'Owner B instruction' }],
  });
  view.observe.mockClear();
  view.changeOwner('owner-b');
  expect(view.observe.mock.calls[0][0]).not.toContain('Please inspect the pump');
  await screen.findByText('Owner B instruction');
  view.changeOwner(undefined);
  expect(screen.queryByText('Owner B instruction')).toBeNull();
});

it('shows the persisted score and threshold without displaying internal policy details', async () => {
  const scored: ActionLogItem = {
    ...completed,
    crs: {
      score: 10,
      threshold: 16,
      decision: 'auto_execute',
      reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
      policyVersions: [{ scopeType: 'project', scopeId: '764', version: 3 }],
      breakdown: {
        risk: 1,
        urgency: 2,
        importance: 2,
        sensitivity: 1,
        financialLevel: 0,
        exposure: 1,
        contact: 1,
        amount: 'A0',
        delayImpact: 1,
        legalReputation: 1,
      },
    },
  };
  jest.mocked(dataService.getActionLog).mockResolvedValue({ items: [scored] });
  show();
  await screen.findByText(/Score: 10/);
  expect(screen.getByText(/Human review threshold: 16/)).toBeInTheDocument();
  expect(screen.queryByText('Project 764 · version 3')).not.toBeInTheDocument();
  expect(screen.queryByText('Source details')).not.toBeInTheDocument();
});

it('refreshes persisted records on demand and prevents duplicate refresh while the read is pending', async () => {
  jest.mocked(dataService.getActionLog).mockResolvedValueOnce({ items: [] });
  show();
  await screen.findByText('No actions have been recorded yet.');
  let complete!: (value: { items: ActionLogItem[] }) => void;
  jest.mocked(dataService.getActionLog).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Refresh Action Log' }));
  const pending = screen.getByRole('button', { name: 'Refreshing Action Log…' });
  expect(pending).toBeDisabled();
  await userEvent.click(pending);
  expect(dataService.getActionLog).toHaveBeenCalledTimes(2);
  await act(async () => complete({ items: [instruction, completed] }));
  expect(await screen.findByText('Work order created.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Refresh Action Log' })).toBeEnabled();
});

it('identifies a reporting entry as an in-app record without claiming external delivery', async () => {
  const report: ActionLogItem = {
    ...completed,
    eventId: 'in-app-report',
    eventType: 'report_recorded',
    status: 'reported',
    reportedOutcome: 'completed',
    reportingStatus: 'reported',
  };
  jest.mocked(dataService.getActionLog).mockResolvedValue({ items: [report] });
  show();
  expect(await screen.findByText('In-app reporting record')).toBeInTheDocument();
  expect(screen.getByText('In-app report record saved')).toBeInTheDocument();
  expect(screen.queryByText(/notification.*sent|message.*delivered/i)).toBeNull();
});

it('shows an approved WhatsApp send and truthful delivery status without exposing its evidence', async () => {
  jest.mocked(dataService.getActionLog).mockResolvedValue({
    items: [
      {
        ...completed,
        toolName: 'leaf_company_whatsapp_send',
        content: undefined,
        executionEvidence: JSON.stringify({
          state: 'sent',
          delivery: 'not_confirmed',
          clientRequestId: 'private-id',
        }),
        crs: {
          score: 50,
          threshold: 16,
          decision: 'requires_approval',
          reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
          policyVersions: [],
        },
      },
    ],
  });
  show();
  expect(await screen.findByText('WhatsApp sent after your approval')).toBeInTheDocument();
  expect(screen.queryByText('Delivery: not confirmed')).not.toBeInTheDocument();
  expect(screen.getByText(/Score: 50/)).toBeInTheDocument();
  expect(screen.queryByText(/private-id/)).not.toBeInTheDocument();
});

it('shows delivery when it is confirmed by recorded evidence', async () => {
  jest.mocked(dataService.getActionLog).mockResolvedValue({
    items: [
      {
        ...completed,
        toolName: 'leaf_company_whatsapp_send',
        content: undefined,
        executionEvidence: JSON.stringify({ state: 'sent', delivery: 'delivered' }),
      },
    ],
  });
  show();
  expect(await screen.findByText('Delivery: confirmed')).toBeInTheDocument();
});
