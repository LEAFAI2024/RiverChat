import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import CreatePromptForm from '../CreatePromptForm';

let mockUser: { provider: string } | undefined;
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: () => false,
}));
jest.mock('~/hooks/Nav/useDrawerViewport', () => ({ __esModule: true, default: () => false }));
jest.mock('~/Providers', () => ({ usePromptGroupsContext: () => ({ hasAccess: false }) }));
jest.mock('~/data-provider', () => ({ useCreatePrompt: () => ({ mutate: jest.fn() }) }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jest.mock('../../editor/VariablesDropdown', () => () => null);
jest.mock('../../fields/CategorySelector', () => () => null);
jest.mock('../../display/PromptVariables', () => () => null);
jest.mock('../../fields/Description', () => () => null);
jest.mock('../../fields/Command', () => () => null);

function Location() {
  const { pathname, state } = useLocation();
  return <output>{`${pathname}:${state?.existingMasterOnly === true}`}</output>;
}

it.each([
  ['leaf', '/assistant:true'],
  ['local', '/c/new:false'],
])('returns a denied %s user to the correct chat home', async (provider, expected) => {
  mockUser = { provider };
  render(
    <MemoryRouter initialEntries={['/prompts/new']}>
      <Location />
      <CreatePromptForm />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByText(expected)).toBeInTheDocument(), { timeout: 3000 });
});

it('waits for account identity before choosing a return destination', async () => {
  mockUser = undefined;
  render(
    <MemoryRouter initialEntries={['/prompts/new']}>
      <Location />
      <CreatePromptForm />
    </MemoryRouter>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  expect(screen.getByText('/prompts/new:false')).toBeInTheDocument();
});
