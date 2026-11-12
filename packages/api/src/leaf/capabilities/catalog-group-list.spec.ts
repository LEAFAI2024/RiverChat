import { FoundationError } from '../foundation/types';
import { createCapabilityHub } from './catalog';
const id = 'rc.test';
const validate = (group: string) => {
  if (group !== 'allowed') throw new FoundationError('GROUP_NOT_ALLOWED');
};
it('validates group before direct resolve and before list', async () => {
  const resolver = jest.fn(async () => ({ id, revision: 1, source: 'test' }));
  const hub = createCapabilityHub(new Map([[id, resolver]]), validate);
  await expect(hub('other', id)).rejects.toMatchObject({ code: 'GROUP_NOT_ALLOWED' });
  await expect(hub('other', 'list')).rejects.toMatchObject({ code: 'GROUP_NOT_ALLOWED' });
  expect(resolver).not.toHaveBeenCalled();
  await expect(hub('allowed', id)).resolves.toMatchObject({ id });
});
it('rejects a listed resolver returning an unrelated capability', async () => {
  const hub = createCapabilityHub(
    new Map([[id, async () => ({ id: 'other', revision: 1, source: 'test' })]]),
    validate,
  );
  await expect(hub('allowed', 'list')).rejects.toMatchObject({
    code: 'CAPABILITY_HUB_NOT_AVAILABLE',
  });
});
it('preserves omission of permission-denied capabilities from list', async () => {
  const hub = createCapabilityHub(
    new Map([
      [
        id,
        async () => {
          throw new FoundationError('PERMISSION_DENIED');
        },
      ],
    ]),
    validate,
  );
  await expect(hub('allowed', 'list')).resolves.toEqual({ capabilities: [] });
});
