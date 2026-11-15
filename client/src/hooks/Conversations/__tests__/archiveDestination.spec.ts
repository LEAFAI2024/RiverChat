import { leaveArchivedChat } from '../archiveDestination';

describe('leaving an archived conversation', () => {
  it('uses the fixed assistant for LEAF without creating a new conversation', () => {
    const navigate = jest.fn();
    const create = jest.fn();
    leaveArchivedChat('leaf', navigate, create);
    expect(create).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/assistant', {
      replace: true,
      state: { existingMasterOnly: true },
    });
  });

  it('preserves the native new-chat behavior for other providers', () => {
    const navigate = jest.fn();
    const create = jest.fn();
    leaveArchivedChat('local', navigate, create);
    expect(create).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/c/new', { replace: true });
  });

  it('does not navigate when the account is unavailable', () => {
    const navigate = jest.fn();
    const create = jest.fn();
    leaveArchivedChat(undefined, navigate, create);
    expect(create).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
