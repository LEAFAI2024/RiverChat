import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import OnboardingProfile from './OnboardingProfile';

const mockSave = jest.fn();
jest.mock('librechat-data-provider', () => ({ dataService: { saveOnboardingProfile: (...args: unknown[]) => mockSave(...args) } }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { name: 'User', email: 'user@example.test' } }) }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

beforeEach(() => mockSave.mockReset());
it('saves name and phone for the signed-in account before continuing', async () => {
  const complete = jest.fn();
  mockSave.mockResolvedValue({ name: 'User', phone: '123456' });
  render(<OnboardingProfile onComplete={complete} />);
  expect(screen.getByLabelText('com_onboarding_email')).toHaveValue('user@example.test');
  fireEvent.change(screen.getByLabelText('com_onboarding_phone'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_onboarding_continue' }));
  await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  expect(mockSave).toHaveBeenCalledWith({ name: 'User', phone: '123456' });
});
it('keeps the form open when the profile cannot be saved', async () => {
  const complete = jest.fn(); mockSave.mockRejectedValue(new Error('unavailable'));
  render(<OnboardingProfile onComplete={complete} />);
  fireEvent.change(screen.getByLabelText('com_onboarding_phone'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_onboarding_continue' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_onboarding_profile_error');
  expect(complete).not.toHaveBeenCalled();
});
