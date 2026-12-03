import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import OnboardingProjects from './OnboardingProjects';
const mockSelect = jest.fn();
const mockProjects = jest.fn();
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/data-provider/Leaf', () => ({
  useOptionalLeafLifecycle: () => ({ accountId: 'account-a' }),
  useLeafLifecycle: () => ({ context: { data: {}, locked: false } }),
  useSelectLeafRoom: () => ({ mutateAsync: mockSelect, isLoading: false }),
}));
jest.mock('~/data-provider/Leaf/availableProjects', () => ({ useAvailableRiverChatProjects: () => mockProjects() }));
beforeEach(() => { jest.clearAllMocks(); mockProjects.mockReturnValue({ data: [{ groupId: 'project-a', name: 'Project A' }] }); });
it('selects a server-authorized project only after its workspace is ready', async () => {
  const onComplete = jest.fn();
  mockSelect.mockResolvedValue({ state: 'READY', type: 'single', groupIds: ['project-a'] });
  render(<OnboardingProjects busy={false} onComplete={onComplete} />);
  fireEvent.click(screen.getByLabelText('Project A'));
  fireEvent.click(screen.getByText('com_onboarding_select_project'));
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  expect(mockSelect).toHaveBeenCalledWith({ type: 'single', groupIds: ['project-a'] });
});
it('does not complete when the selected workspace is not ready', async () => {
  const onComplete = jest.fn(); mockSelect.mockResolvedValue({ state: 'PENDING', type: 'single', groupIds: ['project-a'] });
  render(<OnboardingProjects busy={false} onComplete={onComplete} />);
  fireEvent.click(screen.getByLabelText('Project A'));
  fireEvent.click(screen.getByText('com_onboarding_select_project'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onComplete).not.toHaveBeenCalled();
});
