import { getDefaultStore } from 'jotai';
import userEvent from '@testing-library/user-event';
import { act, render, screen, within } from '@testing-library/react';
import type { TBalanceResponse, TConversation } from 'librechat-data-provider';
import type { TokenUsageView } from '~/hooks/Chat/useTokenUsage';
import { TokenCredits, AutoRefill } from '~/components/Nav/Settings/BillingControls';
import { compactingConversationAtom } from '~/hooks/Chat/useCompactConversation';
import TokenUsage from './index';

const mockStartupConfig = jest.fn();
const mockBalance = jest.fn();
const mockTokenUsage = jest.fn();
const mockBalanceQuery = jest.fn();
const mockControllerMount = jest.fn();
const mockControllerUnmount = jest.fn();
const mockAuth = jest.fn();
const mockManualCompaction = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartupConfig() }),
  useGetUserBalance: (config?: { enabled?: boolean }) =>
    config?.enabled === false
      ? { data: undefined, isError: false, isFetched: false }
      : (mockBalanceQuery() ?? { data: mockBalance(), isError: false, isFetched: true }),
  useGetLangfuseSessionLinkQuery: () => ({ data: undefined }),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => mockAuth(),
}));

jest.mock('~/hooks/Chat/useTokenUsage', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: function useUsage(...args: unknown[]) {
      useEffect(() => {
        mockControllerMount();
        return () => mockControllerUnmount();
      }, []);
      return mockTokenUsage(...args);
    },
  };
});

jest.mock('~/hooks/Chat/useCompactConversation', () => {
  const actual = jest.requireActual<typeof import('~/hooks/Chat/useCompactConversation')>(
    '~/hooks/Chat/useCompactConversation',
  );
  return {
    ...actual,
    __esModule: true,
    default: () => mockManualCompaction(),
  };
});

jest.mock('./Breakdown', () => ({
  __esModule: true,
  default: () => <div data-testid="context-breakdown-stub" />,
}));

const NOW = Date.parse('2026-07-05T00:00:00.000Z');

const balance: TBalanceResponse = {
  tokenCredits: 3_100_000,
  autoRefillEnabled: true,
  refillAmount: 5_000_000,
  refillIntervalValue: 7,
  refillIntervalUnit: 'days',
  lastRefill: '2026-07-01T00:00:00.000Z',
};

const config = ({
  balanceEnabled = true,
  display = 'credits',
  contextUsage,
}: {
  balanceEnabled?: boolean;
  display?: string;
  contextUsage?: boolean;
} = {}) => ({
  balance: { enabled: balanceEnabled, startBalance: 20_000, display },
  interface: { contextUsage, currency: { code: 'USD', rate: 1 } },
});

const usage = (usedTokens: number) =>
  ({ usedTokens, maxTokens: 200_000, percent: (usedTokens / 200_000) * 100 }) as TokenUsageView;

const conversation = { conversationId: 'convo-1', endpoint: 'openAI' } as TConversation;

const renderGauge = () =>
  render(<TokenUsage index={0} conversation={conversation} isSubmitting={false} />);

const openCard = async () => {
  const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
  await act(async () => {
    await user.click(screen.getByTestId('token-usage'));
  });
  return screen.findByRole('dialog');
};

describe('TokenUsage gauge', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    mockBalance.mockReturnValue(balance);
    mockTokenUsage.mockReturnValue(usage(0));
    mockBalanceQuery.mockReset();
    mockAuth.mockReturnValue({ isAuthenticated: true, user: { role: 'USER' } });
    mockManualCompaction.mockImplementation(() => {
      throw new Error('Nonvisual usage must not acquire manual composer actions');
    });
    getDefaultStore().set(compactingConversationAtom, null);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('stays hidden on a fresh chat when balance is off', () => {
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false }));
    renderGauge();
    expect(screen.queryByTestId('token-usage')).not.toBeInTheDocument();
  });

  it('shows the balance on a fresh chat when balance is on', async () => {
    mockStartupConfig.mockReturnValue(config());
    renderGauge();
    const card = await openCard();
    expect(within(card).getByTestId('balance-summary')).toBeInTheDocument();
    expect(within(card).queryByTestId('context-breakdown-stub')).not.toBeInTheDocument();
  });

  it.each(['USER', 'ADMIN'])('shows balance without technical context for %s', async (role) => {
    mockStartupConfig.mockReturnValue(config());
    mockAuth.mockReturnValue({ isAuthenticated: true, user: { role } });
    mockTokenUsage.mockReturnValue(usage(83_200));
    renderGauge();
    const card = await openCard();
    expect(within(card).getByTestId('balance-summary')).toBeInTheDocument();
    expect(within(card).queryByTestId('context-breakdown-stub')).not.toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: 'Context usage' })).not.toBeInTheDocument();
    expect(screen.queryByText('Context window')).not.toBeInTheDocument();
    expect(mockTokenUsage).toHaveBeenCalledWith({ index: 0, conversation, isSubmitting: false });
  });

  it('keeps balance and the usage controller when context usage is off', async () => {
    mockStartupConfig.mockReturnValue(config({ contextUsage: false, display: 'percent' }));
    renderGauge();
    expect(mockTokenUsage).toHaveBeenCalledWith({ index: 0, conversation, isSubmitting: false });
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('meter', { name: 'Share of balance used' })).toHaveAttribute(
      'aria-valuenow',
      '38',
    );
    const card = await openCard();
    expect(within(card).getByTestId('balance-value')).toHaveTextContent('38% used');
  });

  it('reads an unknown display mode from an unvalidated override as credits', async () => {
    mockStartupConfig.mockReturnValue(config({ display: 'dollars' }));
    renderGauge();
    const card = await openCard();
    expect(within(card).getByRole('heading', { name: 'Balance' })).toBeInTheDocument();
    expect(within(card).getByTestId('balance-value')).toHaveTextContent('3,100,000 credits');
  });

  it('keeps the card inside the viewport', async () => {
    mockStartupConfig.mockReturnValue(config());
    renderGauge();
    const card = await openCard();
    expect(card).toHaveClass(
      'max-h-[calc(100dvh-1rem)]',
      'max-w-[calc(100vw-1rem)]',
      'overflow-y-auto',
    );
  });

  it('keeps the usage controller mounted when balance opens, closes or is disabled', async () => {
    mockStartupConfig.mockReturnValue(config());
    mockTokenUsage.mockReturnValue(usage(83_200));
    const { rerender, unmount } = renderGauge();
    await openCard();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    await user.keyboard('{Escape}');
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false }));
    rerender(<TokenUsage index={0} conversation={{ ...conversation }} isSubmitting />);
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
    expect(mockControllerUnmount).not.toHaveBeenCalled();
    expect(screen.queryByTestId('token-usage')).not.toBeInTheDocument();
    mockStartupConfig.mockReturnValue(config());
    rerender(<TokenUsage index={0} conversation={{ ...conversation }} isSubmitting />);
    await openCard();
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
    expect(mockControllerUnmount).not.toHaveBeenCalled();
    unmount();
    expect(mockControllerUnmount).toHaveBeenCalledTimes(1);
  });

  it('keeps the controller mounted across context visibility changes while submitting', () => {
    mockStartupConfig.mockReturnValue(config({ contextUsage: false, balanceEnabled: false }));
    const { rerender, unmount, container } = renderGauge();
    expect(container).toBeEmptyDOMElement();
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
    for (const contextUsage of [true, false]) {
      mockStartupConfig.mockReturnValue(config({ contextUsage, balanceEnabled: false }));
      rerender(<TokenUsage index={0} conversation={{ ...conversation }} isSubmitting />);
      expect(mockTokenUsage).toHaveBeenLastCalledWith({
        index: 0,
        conversation,
        isSubmitting: true,
      });
      expect(mockControllerMount).toHaveBeenCalledTimes(1);
      expect(mockControllerUnmount).not.toHaveBeenCalled();
      expect(container).toBeEmptyDOMElement();
    }
    unmount();
    expect(mockControllerUnmount).toHaveBeenCalledTimes(1);
  });

  it.each(['USER', 'ADMIN'])('renders no technical control for %s when balance is off', (role) => {
    mockAuth.mockReturnValue({ isAuthenticated: true, user: { role } });
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false }));
    mockTokenUsage.mockReturnValue(usage(83_200));
    const { container } = renderGauge();
    expect(container).toBeEmptyDOMElement();
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
  });

  it('waits for startup config before mounting the usage controller or balance', () => {
    mockStartupConfig.mockReturnValue(undefined);
    const { container } = renderGauge();
    expect(container).toBeEmptyDOMElement();
    expect(mockControllerMount).not.toHaveBeenCalled();
    expect(mockBalanceQuery).not.toHaveBeenCalled();
  });

  it('tints the balance-only ring with the balance tone, amber until empty', () => {
    mockStartupConfig.mockReturnValue(config({ contextUsage: false }));
    mockBalance.mockReturnValue({ ...balance, tokenCredits: 400_000 });
    renderGauge();
    const meter = screen.getByRole('meter', { name: 'Share of balance used' });
    expect(meter).toHaveAttribute('aria-valuenow', '92');
    const ring = meter.querySelectorAll('circle')[1];
    expect(ring).toHaveClass('stroke-status-warning');
    expect(ring).not.toHaveClass('stroke-status-error');
  });

  it('exposes no valueless meter while the balance-only gauge has nothing to measure', () => {
    mockBalance.mockReturnValue({ tokenCredits: 900, autoRefillEnabled: false });
    mockStartupConfig.mockReturnValue({
      ...config({ contextUsage: false, display: 'percent' }),
      balance: { enabled: true, startBalance: 0, display: 'percent' },
    });
    renderGauge();
    expect(screen.getByTestId('token-usage')).toBeInTheDocument();
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });

  it('keeps the nonvisual controller when context usage and balance are off', () => {
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false, contextUsage: false }));
    const { container } = renderGauge();
    expect(container).toBeEmptyDOMElement();
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
  });

  it('tracks compaction settlement without manual actions when context usage is off', () => {
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false, contextUsage: false }));
    const store = getDefaultStore();
    store.set(compactingConversationAtom, conversation.conversationId);
    const { rerender, container } = render(
      <TokenUsage index={0} conversation={conversation} isSubmitting />,
    );
    expect(store.get(compactingConversationAtom)).toBe(conversation.conversationId);
    rerender(<TokenUsage index={0} conversation={conversation} isSubmitting={false} />);
    expect(store.get(compactingConversationAtom)).toBeNull();
    expect(mockManualCompaction).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('does not acquire manual actions when a new conversation receives its saved id', () => {
    mockStartupConfig.mockReturnValue(config({ balanceEnabled: false, contextUsage: false }));
    const { rerender } = render(
      <TokenUsage
        index={0}
        conversation={{ ...conversation, conversationId: 'new' }}
        isSubmitting
      />,
    );
    rerender(<TokenUsage index={0} conversation={conversation} isSubmitting={false} />);
    expect(mockManualCompaction).not.toHaveBeenCalled();
    expect(mockControllerMount).toHaveBeenCalledTimes(1);
    expect(mockControllerUnmount).not.toHaveBeenCalled();
  });

  it('agrees with the card when auto-refill is on but the refill amount is not positive', async () => {
    mockStartupConfig.mockReturnValue(config());
    mockBalance.mockReturnValue({ ...balance, refillAmount: 0 });
    renderGauge();
    const card = await openCard();
    expect(within(card).getByTestId('balance-refill')).toHaveTextContent(
      "Doesn't refill automatically",
    );
    const settings = render(<AutoRefill />);
    expect(settings.container).toHaveTextContent('Auto-Refill is disabled.');
    expect(settings.container).not.toHaveTextContent('Error loading auto-refill settings.');
  });

  it.each([
    ['loading', { data: undefined, isError: false, isFetched: false }, 'auto-refill-loading'],
    ['failed', { data: undefined, isError: true, isFetched: true }, 'alert'],
  ] as const)(
    'shows the auto-refill row %s on its own when settings search hides the balance row',
    (_state, query, marker) => {
      mockStartupConfig.mockReturnValue(config());
      mockBalanceQuery.mockReturnValue(query);
      const settings = render(<AutoRefill />);
      const node =
        marker === 'alert'
          ? within(settings.container).getByRole('alert')
          : within(settings.container).getByTestId(marker);
      expect(node).toBeInTheDocument();
      if (marker === 'alert') {
        expect(node).toHaveTextContent('Error loading auto-refill settings.');
      }
    },
  );

  it.each(['credits', 'currency', 'percent'] as const)(
    'shows the same %s reading in the gauge and in settings',
    async (display) => {
      mockStartupConfig.mockReturnValue(config({ display }));
      renderGauge();
      const card = await openCard();
      const gauge = within(card).getByTestId('balance-summary').textContent;

      const settings = render(
        <>
          <TokenCredits />
          <AutoRefill />
        </>,
      );
      const settingsSummary = within(settings.container).getByTestId('balance-summary');
      expect(settingsSummary.textContent).toBe(gauge);

      const refillRow = within(settings.container).queryByText('Refill Amount:');
      if (display === 'percent') {
        expect(refillRow).not.toBeInTheDocument();
        expect(settings.container).not.toHaveTextContent(/5,000,000|\$5\.00/);
      } else {
        const amount =
          display === 'currency'
            ? new Intl.NumberFormat(undefined, {
                style: 'currency',
                currency: 'USD',
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }).format(5)
            : '5,000,000';
        expect(refillRow?.nextElementSibling).toHaveTextContent(amount);
        expect(gauge).toContain(`+${amount}`);
      }
    },
  );
});
