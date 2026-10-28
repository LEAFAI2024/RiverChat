import { createRcAutoProvisioner } from './auto';

const actor = { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' };
const setup = () => ({
  readRoom: jest.fn(),
  verifyProject: jest.fn().mockResolvedValue(true),
  provision: jest.fn().mockResolvedValue(undefined),
});

it('creates only the explicitly selected and verified project', async () => {
  const deps = setup();
  deps.readRoom.mockResolvedValue({ type: 'single', groupIds: ['site'], state: 'READY' });
  expect(await createRcAutoProvisioner(deps)(actor)).toEqual({ ok: true, status: 'ready' });
  expect(deps.verifyProject).toHaveBeenCalledWith(actor, 'site');
  expect(deps.provision).toHaveBeenCalledWith(actor, ['site']);
});

it.each([null, { type: 'all-group', groupIds: ['a', 'b'], state: 'READY' }])(
  'does not invent a site or mass-create for an unselected or multi-site room',
  async (room) => {
    const deps = setup();
    deps.readRoom.mockResolvedValue(room);
    expect(await createRcAutoProvisioner(deps)(actor)).toEqual({
      ok: true,
      status: 'project_required',
    });
    expect(deps.provision).not.toHaveBeenCalled();
  },
);

it.each([
  { type: 'single', groupIds: [], state: 'READY' },
  { type: 'single', groupIds: ['a', 'b'], state: 'READY' },
  { type: 'single', groupIds: ['a'], state: 'STALE' },
])('fails closed for invalid or stale selected scope', async (room) => {
  const deps = setup();
  deps.readRoom.mockResolvedValue(room);
  expect(await createRcAutoProvisioner(deps)(actor)).toEqual({
    ok: false,
    error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE',
  });
  expect(deps.provision).not.toHaveBeenCalled();
});

it('does not provision if current authority denies the site', async () => {
  const deps = setup();
  deps.readRoom.mockResolvedValue({ type: 'single', groupIds: ['site'], state: 'READY' });
  deps.verifyProject.mockResolvedValue(false);
  expect(await createRcAutoProvisioner(deps)(actor)).toEqual({
    ok: false,
    error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE',
  });
  expect(deps.provision).not.toHaveBeenCalled();
});

it('propagates storage failure rather than reporting successful setup', async () => {
  const deps = setup();
  deps.readRoom.mockResolvedValue({ type: 'single', groupIds: ['site'], state: 'READY' });
  deps.provision.mockRejectedValue(new Error('failed'));
  await expect(createRcAutoProvisioner(deps)(actor)).rejects.toThrow('failed');
});
