import { parseAvailableRiverChatProjects } from './availableProjects';

describe('parseAvailableRiverChatProjects', () => {
  it('accepts an empty authorized roster', () => {
    expect(parseAvailableRiverChatProjects({ projects: [] })).toEqual([]);
  });

  it('returns only the strict server-provided project id and name', () => {
    expect(
      parseAvailableRiverChatProjects({
        projects: [{ groupId: '772', name: 'Hillcrest' }],
      }),
    ).toEqual([{ groupId: '772', name: 'Hillcrest' }]);
  });

  it('rejects duplicate project ids instead of displaying an ambiguous roster', () => {
    expect(() =>
      parseAvailableRiverChatProjects({
        projects: [
          { groupId: '772', name: 'Hillcrest' },
          { groupId: '772', name: 'Hillcrest duplicate' },
        ],
      }),
    ).toThrow();
  });

  it('rejects extra fields instead of trusting client-supplied access data', () => {
    expect(() =>
      parseAvailableRiverChatProjects({
        projects: [{ groupId: '772', name: 'Hillcrest', enabled: true }],
      }),
    ).toThrow();
  });
});
