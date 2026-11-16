import React from 'react';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Agent } from 'librechat-data-provider';
import AgentAppearance from '../Appearance';
import '@testing-library/jest-dom';

jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { id: 'user-1' } }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: {
    getAgentAppearance: jest.fn(),
    setAgentAppearance: jest.fn(),
    clearAgentAppearance: jest.fn(),
  },
}));
jest.mock('~/components/UnifiedSidebar/AssistantFaceIcon', () => ({
  __esModule: true,
  default: ({ mood, accessory }: { mood: string; accessory: string }) => (
    <span data-testid="face">
      {mood}/{accessory}
    </span>
  ),
}));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () =>
    mockMasterAgentId ? { context: { data: { masterAgentId: mockMasterAgentId } } } : null,
}));

const agent = { id: 'agent_1', name: 'Staff Agent' } as Agent;
const leafAssistant = { id: 'marketplace_leaf', name: 'LEAF Assistant' } as Agent;
let mockMasterAgentId: string | null = null;
const get = dataService.getAgentAppearance as jest.Mock;
const save = dataService.setAgentAppearance as jest.Mock;
const clear = dataService.clearAgentAppearance as jest.Mock;
const renderAvatar = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AgentAppearance agent={agent} editable />
    </QueryClientProvider>,
  );
};
beforeEach(() => {
  mockMasterAgentId = null;
  get.mockReset();
  save.mockReset();
  clear.mockReset();
});

test('resets saved appearances only after confirmation', async () => {
  get.mockResolvedValue({ agent_1: 'glasses' });
  clear.mockResolvedValue({ ok: true });
  const user = userEvent.setup();
  renderAvatar();
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await screen.findByRole('button', { name: 'com_ui_agent_appearance_glasses' });
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_reset_all' }));
  expect(clear).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'com_ui_confirm' }));
  await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getAllByTestId('face')[0]).toHaveTextContent('happy/none'));
});

test('saves a selected appearance for the agent and shows it after loading again', async () => {
  get.mockResolvedValue({});
  save.mockResolvedValue({ appearance: 'glasses' });
  const user = userEvent.setup();
  const view = renderAvatar();
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await user.click(await screen.findByRole('button', { name: 'com_ui_agent_appearance_glasses' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('agent_1', 'glasses'));
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('happy/glasses'));
  view.unmount();
  get.mockResolvedValue({ agent_1: 'glasses' });
  renderAvatar();
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('happy/glasses'));
});

it.each([
  ['sunglasses', 'happy/sunglasses'],
  ['tongue', 'tongue/none'],
  ['toothy', 'toothy/none'],
] as const)('lets the user select and save the %s avatar', async (appearance, face) => {
  get.mockResolvedValue({});
  save.mockResolvedValue({ appearance });
  const user = userEvent.setup();
  renderAvatar();
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  const choice = await screen.findByRole('button', {
    name: `com_ui_agent_appearance_${appearance}`,
  });
  await user.click(choice);
  await waitFor(() => expect(save).toHaveBeenCalledWith('agent_1', appearance));
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent(face));
});

test('uses the configured Master ID for the LEAF Assistant Marketplace avatar', async () => {
  mockMasterAgentId = 'configured_master';
  get.mockResolvedValue({ marketplace_leaf: 'happy', configured_master: 'angry' });
  save.mockResolvedValue({ appearance: 'focused' });
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <QueryClientProvider client={client}>
      <AgentAppearance agent={leafAssistant} editable />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('angry/none'));
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await user.click(await screen.findByRole('button', { name: 'com_ui_agent_appearance_focused' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith('configured_master', 'focused'));
  await waitFor(() =>
    expect(client.getQueryData(['agentAppearance', 'user-1'])).toEqual({
      marketplace_leaf: 'happy',
      configured_master: 'focused',
    }),
  );
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('focused/none'));
});

test('a failed save stays open and reports an error', async () => {
  get.mockResolvedValue({});
  save.mockRejectedValue(new Error('failed'));
  const user = userEvent.setup();
  renderAvatar();
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await user.click(await screen.findByRole('button', { name: 'com_ui_agent_appearance_happy' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_agent_appearance_save_error');
});

test('can restore the original avatar', async () => {
  get.mockResolvedValue({ agent_1: 'glasses' });
  save.mockResolvedValue({ appearance: 'original' });
  const user = userEvent.setup();
  renderAvatar();
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await user.click(await screen.findByRole('button', { name: 'com_ui_agent_appearance_original' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('agent_1', 'original'));
});

test('retries an unsuccessful preference load', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ agent_1: 'glasses' });
  const user = userEvent.setup();
  renderAvatar();
  const trigger = screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' });
  await user.click(trigger);
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(
    await screen.findByRole('button', { name: 'com_ui_agent_appearance_glasses' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(trigger).toHaveFocus());
});

test('an older background response cannot overwrite a newly saved choice', async () => {
  let finishOld: ((value: Record<string, string>) => void) | undefined;
  get.mockResolvedValueOnce({ agent_1: 'happy' }).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  save.mockResolvedValue({ appearance: 'glasses' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <AgentAppearance agent={agent} editable />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(client.getQueryData(['agentAppearance', 'user-1'])).toEqual({ agent_1: 'happy' }),
  );
  void client.refetchQueries();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_choose' }));
  await user.click(screen.getByRole('button', { name: 'com_ui_agent_appearance_glasses' }));
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('happy/glasses'));
  finishOld?.({ agent_1: 'happy' });
  await waitFor(() => expect(screen.getByTestId('face')).toHaveTextContent('happy/glasses'));
});
