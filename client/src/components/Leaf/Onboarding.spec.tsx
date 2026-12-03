import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Onboarding from './Onboarding';

const mockService = { getOnboardingPmsSuggestions: jest.fn(), searchOnboardingCompanies: jest.fn(), requestOnboardingCompany: jest.fn(), getOnboardingMyRequests: jest.fn(), registerOnboardingCompany: jest.fn(), completeOnboarding: jest.fn() };
const mockSetUser = jest.fn();
const mockNavigate = jest.fn();
jest.mock('librechat-data-provider', () => ({ dataService: {
  getOnboardingPmsSuggestions: (...args: unknown[]) => mockService.getOnboardingPmsSuggestions(...args),
  searchOnboardingCompanies: (...args: unknown[]) => mockService.searchOnboardingCompanies(...args),
  requestOnboardingCompany: (...args: unknown[]) => mockService.requestOnboardingCompany(...args),
  getOnboardingMyRequests: (...args: unknown[]) => mockService.getOnboardingMyRequests(...args),
  registerOnboardingCompany: (...args: unknown[]) => mockService.registerOnboardingCompany(...args),
  completeOnboarding: (...args: unknown[]) => mockService.completeOnboarding(...args),
} }));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('recoil', () => ({ useSetRecoilState: () => mockSetUser }));
jest.mock('~/store', () => ({ __esModule: true, default: { user: 'user' } }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { id: 'user-a', email: 'user@example.test' }, setUser: mockSetUser }) }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('./OnboardingProfile', () => ({ __esModule: true, default: ({ onComplete }: { onComplete(profile: { name: string; phone: string }): void }) => <button onClick={() => onComplete({ name: 'User', phone: '123' })}>profile</button> }));
jest.mock('./OnboardingProjects', () => ({ __esModule: true, default: () => <div>projects</div> }));
beforeEach(() => { jest.clearAllMocks(); sessionStorage.clear(); mockService.getOnboardingMyRequests.mockResolvedValue({ requests: [] }); mockService.getOnboardingPmsSuggestions.mockResolvedValue({ suggestions: [] }); });
it('shows PMS matches as suggestions and searches for the company without granting access', async () => {
  mockService.getOnboardingPmsSuggestions.mockResolvedValue({ suggestions: [{ projectId: 'p1', projectName: 'Project One', companyName: 'Company A' }] });
  mockService.searchOnboardingCompanies.mockResolvedValue({ companies: [{ companyId: 'company-a', name: 'Company A' }] });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile'));
  expect(await screen.findByText('Project One — Company A')).toBeTruthy();
  fireEvent.click(screen.getByText('com_onboarding_pms_find_company'));
  await waitFor(() => expect(mockService.searchOnboardingCompanies).toHaveBeenCalledWith('Company A'));
  expect(mockService.requestOnboardingCompany).not.toHaveBeenCalled();
  expect(await screen.findByText('com_onboarding_request_join')).toBeTruthy();
});
it('reports a PMS lookup failure while allowing personal onboarding', async () => {
  mockService.getOnboardingPmsSuggestions.mockRejectedValue(new Error('unavailable'));
  mockService.completeOnboarding.mockResolvedValue({ status: 'complete', mode: 'personal' });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile'));
  expect(await screen.findByText('com_onboarding_pms_unavailable')).toBeTruthy();
  fireEvent.click(screen.getByText('com_onboarding_personal'));
  await waitFor(() => expect(mockService.completeOnboarding).toHaveBeenCalledWith({ mode: 'personal' }));
});
it('completes a personal account without company authority', async () => {
  mockService.completeOnboarding.mockResolvedValue({ status: 'complete', mode: 'personal' });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile')); fireEvent.click(screen.getByText('com_onboarding_personal'));
  await waitFor(() => expect(mockService.completeOnboarding).toHaveBeenCalledWith({ mode: 'personal' }));
  expect(mockNavigate).toHaveBeenCalledWith('/assistant', { replace: true });
  expect(mockService.registerOnboardingCompany).not.toHaveBeenCalled();
});
it('submits an existing company request before completing company setup', async () => {
  mockService.searchOnboardingCompanies.mockResolvedValue({ companies: [{ companyId: 'company-a', name: 'Company A' }] });
  mockService.requestOnboardingCompany.mockResolvedValue({ request: { companyId: 'company-a', status: 'pending' } });
  mockService.completeOnboarding.mockResolvedValue({ status: 'complete', mode: 'company' });
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => '11111111-1111-4111-8111-111111111111', configurable: true });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile')); fireEvent.click(screen.getByText('com_onboarding_company'));
  fireEvent.change(screen.getByLabelText('com_onboarding_company_name'), { target: { value: 'Company' } });
  fireEvent.click(screen.getByText('com_onboarding_search'));
  fireEvent.click(await screen.findByText('com_onboarding_request_join'));
  fireEvent.click(await screen.findByText('com_onboarding_continue'));
  await waitFor(() => expect(mockService.completeOnboarding).toHaveBeenCalledWith({ mode: 'company', companyId: 'company-a' }));
});
it('registers a new company before completing the founder setup', async () => {
  mockService.registerOnboardingCompany.mockResolvedValue({ status: 'complete', companyId: '11111111-1111-4111-8111-111111111111', operationId: '11111111-1111-4111-8111-111111111111' });
  mockService.completeOnboarding.mockResolvedValue({ status: 'complete', mode: 'company' });
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => '11111111-1111-4111-8111-111111111111', configurable: true });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile')); fireEvent.click(screen.getByText('com_onboarding_company'));
  fireEvent.change(screen.getByLabelText('com_onboarding_company_name'), { target: { value: 'New Company' } });
  fireEvent.click(screen.getByText('com_onboarding_create_company'));
  await waitFor(() => expect(mockService.registerOnboardingCompany).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockService.completeOnboarding).toHaveBeenCalledWith({ mode: 'company', companyId: '11111111-1111-4111-8111-111111111111', operationId: '11111111-1111-4111-8111-111111111111' }));
});
it('allows a different company name after a failed registration', async () => {
  const firstId = '11111111-1111-4111-8111-111111111111';
  const secondId = '22222222-2222-4222-8222-222222222222';
  let calls = 0;
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => calls++ < 2 ? firstId : secondId, configurable: true });
  mockService.registerOnboardingCompany.mockRejectedValueOnce(new Error('name exists')).mockResolvedValueOnce({ status: 'complete', companyId: secondId, operationId: secondId });
  mockService.completeOnboarding.mockResolvedValue({ status: 'complete', mode: 'company' });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile')); fireEvent.click(screen.getByText('com_onboarding_company'));
  const name = screen.getByLabelText('com_onboarding_company_name');
  fireEvent.change(name, { target: { value: 'Existing Company' } });
  fireEvent.click(screen.getByText('com_onboarding_create_company'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  const pending = sessionStorage.getItem('onboarding-founder:user-a:Existing%20Company');
  expect(pending).toBeTruthy();
  fireEvent.change(name, { target: { value: 'Another Company' } });
  fireEvent.click(screen.getByText('com_onboarding_create_company'));
  await waitFor(() => expect(mockService.completeOnboarding).toHaveBeenCalledWith({ mode: 'company', companyId: secondId, operationId: secondId }));
  expect(sessionStorage.getItem('onboarding-founder:user-a:Existing%20Company')).toBe(pending);
});
it('allows a new request after a prior one was rejected', async () => {
  const oldId = '11111111-1111-4111-8111-111111111111';
  const newId = '22222222-2222-4222-8222-222222222222';
  sessionStorage.setItem('onboarding-request:user-a:company-a', oldId);
  mockService.searchOnboardingCompanies.mockResolvedValue({ companies: [{ companyId: 'company-a', name: 'Company A' }] });
  mockService.requestOnboardingCompany.mockResolvedValueOnce({ request: { companyId: 'company-a', status: 'rejected' } }).mockResolvedValueOnce({ request: { companyId: 'company-a', status: 'pending' } });
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => newId, configurable: true });
  render(<Onboarding />); fireEvent.click(screen.getByText('profile')); fireEvent.click(screen.getByText('com_onboarding_company'));
  fireEvent.change(screen.getByLabelText('com_onboarding_company_name'), { target: { value: 'Company' } });
  fireEvent.click(screen.getByText('com_onboarding_search'));
  fireEvent.click(await screen.findByText('com_onboarding_request_join'));
  await waitFor(() => expect(mockService.requestOnboardingCompany).toHaveBeenNthCalledWith(2, 'company-a', newId));
  expect(await screen.findByText('com_onboarding_pending')).toBeTruthy();
});
