import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useMatterProjects } from './matterProjects';

const mockGet = jest.fn();
let mockActive = true;
let mockGeneration = 1;
const mockListeners = new Set<() => void>();
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { leafMatterProjects: 'leafMatterProjects' },
  leafAvailableProjects: () => '/api/auth/leaf/projects/available',
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));
jest.mock('./session', () => ({
  captureLeafSession: (id: string) => ({ accountId: id, generation: mockGeneration }),
  isLeafSessionCurrent: (session: { generation: number }) =>
    mockActive && session.generation === mockGeneration,
  subscribeLeafSession: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
}));

function setup(accountId = 'u1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(({ id }) => useMatterProjects(id), {
    wrapper,
    initialProps: { id: accountId },
  });
  return { ...hook, client };
}

describe('Matter available project selector', () => {
  beforeEach(() => {
    mockActive = true;
    mockGeneration = 1;
    mockGet.mockReset();
    mockListeners.clear();
  });
  it('exposes server projects as limited selector hints and retains personal scope', async () => {
    mockGet.mockResolvedValue({ projects: [{ groupId: '764', name: 'Hillcrest' }] });
    const { result } = setup();
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    expect(result.current.coverage).toBe('available_only');
    expect(result.current.selectedScope).toEqual({ kind: 'personal' });
    act(() => result.current.setScope({ kind: 'project', groupId: '764' }));
    expect(result.current.selectedScope).toEqual({ kind: 'project', groupId: '764' });
    act(() => result.current.setScope({ kind: 'project', groupId: '765' }));
    expect(result.current.selectedScope).toBeNull();
    expect(mockGet).toHaveBeenCalledWith(
      '/api/auth/leaf/projects/available',
      expect.objectContaining({ signal: expect.anything() }),
    );
  });
  it('fails closed on unavailable or invalid projects but retains personal selection', async () => {
    mockGet.mockResolvedValue({ projects: [{ groupId: '', name: 'Invalid' }] });
    const { result } = setup();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.projects).toBeUndefined();
    expect(result.current.selectedScope).toEqual({ kind: 'personal' });
  });
  it('does not reuse the prior account project selection after switching accounts', async () => {
    mockGet.mockResolvedValue({ projects: [{ groupId: '764', name: 'Hillcrest' }] });
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    act(() => result.current.setScope({ kind: 'project', groupId: '764' }));
    expect(result.current.selectedScope).toEqual({ kind: 'project', groupId: '764' });
    rerender({ id: 'u2' });
    expect(result.current.selectedScope).toBeNull();
  });
  it('hides old project scope when session is locked', async () => {
    mockGet.mockResolvedValue({ projects: [{ groupId: '764', name: 'Hillcrest' }] });
    const { result } = setup();
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    act(() => result.current.setScope({ kind: 'project', groupId: '764' }));
    act(() => {
      mockActive = false;
      mockGeneration++;
      mockListeners.forEach((listener) => listener());
    });
    expect(result.current.projects).toBeUndefined();
    expect(result.current.selectedScope).toBeNull();
  });
});
