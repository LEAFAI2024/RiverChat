import { fireEvent, render, screen } from '@testing-library/react';
import { MATTER_DEFAULT_AGENT_MASTER } from '~/components/Leaf/Matter/preferences';
import MatterAnalysisStrength from './AnalysisStrength';
import MatterDefaultAgent from './DefaultAgent';

const mockMutate = jest.fn();
let mockUser: { personalization?: Record<string, unknown> } | undefined;
let mockAgentsMap: Record<string, { id: string; name: string }> | undefined;

jest.mock('@librechat/client', () => {
  const ReactLib = jest.requireActual<typeof import('react')>('react');
  return {
    Dropdown: ({
      value,
      options,
      onChange,
      testId,
      ...props
    }: {
      value: string;
      options: Array<string | { value: string | number | null; label?: string }>;
      onChange: (value: string) => void;
      testId: string;
    }) =>
      ReactLib.createElement(
        'select',
        {
          ...props,
          'data-testid': testId,
          value,
          onChange: (event: { target: { value: string } }) => onChange(event.target.value),
        },
        options.map((option) => {
          const item = typeof option === 'string' ? { value: option, label: option } : option;
          return ReactLib.createElement(
            'option',
            { key: String(item.value), value: String(item.value) },
            item.label,
          );
        }),
      ),
    useToastContext: () => ({ showToast: jest.fn() }),
  };
});
jest.mock('~/data-provider', () => ({
  useGetUserQuery: () => ({ data: mockUser }),
  useUpdateUserPreferencesMutation: () => ({ mutate: mockMutate, isLoading: false }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/Providers', () => ({ useAgentsMapContext: () => mockAgentsMap }));

beforeEach(() => {
  mockMutate.mockReset();
  mockUser = { personalization: {} };
  mockAgentsMap = { finance_agent: { id: 'finance_agent', name: 'Finance Agent' } };
});

it('defaults Matter analysis strength to 3 and persists a selected threshold', () => {
  render(<MatterAnalysisStrength />);
  const input = screen.getByTestId('matter-analysis-strength');
  expect(input).toHaveValue('3');
  fireEvent.change(input, { target: { value: '5' } });
  expect(mockMutate).toHaveBeenCalledWith({ matterObservationMinimumScore: 5 });
});

it('defaults to LEAF Assistant, lets a customer choose an agent, and shows continuity guidance', () => {
  render(<MatterDefaultAgent />);
  const input = screen.getByTestId('matter-default-agent');
  expect(input).toHaveValue(MATTER_DEFAULT_AGENT_MASTER);
  expect(
    screen.getByRole('option', { name: 'com_ui_matter_default_agent_master' }),
  ).toBeInTheDocument();
  expect(screen.getByText('com_ui_matter_default_agent_warning')).toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'finance_agent' } });
  expect(mockMutate).toHaveBeenCalledWith({ matterDefaultAgentId: 'finance_agent' });
});
