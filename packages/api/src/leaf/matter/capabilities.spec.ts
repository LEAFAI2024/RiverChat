import { createCapabilityHub, matterIntentCaptureCapabilityId } from '../capabilities/catalog';
import { FoundationError } from '../foundation/types';
import { createMatterIntentCapabilityResolver } from './capabilities';
import { MATTER_SIGNAL_TOOL } from './signal';

describe('Matter intent Capability Hub registration', () => {
  it('resolves the local signal descriptor through the request Hub for the authorized source Project', async () => {
    const authorizeSourceProject = jest.fn(async (groupId: string) => {
      if (groupId !== '764') throw new FoundationError('GROUP_NOT_AUTHORIZED');
    });
    const resolvers = new Map([
      [
        matterIntentCaptureCapabilityId,
        createMatterIntentCapabilityResolver({ authorizeSourceProject }),
      ],
    ]);
    const hub = createCapabilityHub(resolvers, (groupId) => {
      if (groupId !== '764') throw new FoundationError('GROUP_NOT_AUTHORIZED');
    });

    await expect(hub('764', matterIntentCaptureCapabilityId)).resolves.toMatchObject({
      id: matterIntentCaptureCapabilityId,
      revision: 1,
      source: 'riverchat_matter',
      tool: MATTER_SIGNAL_TOOL,
      authorization: {
        feature: 'LEAF_MATTER',
        permissions: ['READ', 'USE'],
      },
      implementations: [
        { sourceKind: 'local', runtime: 'riverchat_agent', toolName: MATTER_SIGNAL_TOOL },
      ],
    });
    expect(authorizeSourceProject).toHaveBeenCalledWith('764');
    await expect(hub('764', 'list')).resolves.toMatchObject({
      capabilities: [{ id: matterIntentCaptureCapabilityId, revision: 1 }],
    });
    expect(authorizeSourceProject).toHaveBeenCalledTimes(2);
  });

  it('omits the signal from discovery when the source Project is no longer authorized', async () => {
    const resolvers = new Map([
      [
        matterIntentCaptureCapabilityId,
        createMatterIntentCapabilityResolver({
          authorizeSourceProject: async () => {
            throw new FoundationError('GROUP_NOT_AUTHORIZED');
          },
        }),
      ],
    ]);
    const hub = createCapabilityHub(resolvers, () => undefined);

    await expect(hub('764', matterIntentCaptureCapabilityId)).rejects.toMatchObject({
      code: 'GROUP_NOT_AUTHORIZED',
    });
    await expect(hub('764', 'list')).resolves.toEqual({ capabilities: [] });
  });

  it('exposes no actor, Matter target, or authorization fields in model parameters', async () => {
    const resolver = createMatterIntentCapabilityResolver({
      authorizeSourceProject: async () => undefined,
    });
    const descriptor = await resolver('764');
    const properties = descriptor.parameters?.properties as Record<string, unknown>;
    const issues = properties.issues as Record<string, unknown>;

    expect(Object.keys(properties)).toEqual(['issues']);
    expect(issues.minItems).toBeUndefined();
    expect(descriptor.description).toContain('exactly once');
    expect(properties).not.toHaveProperty('userId');
    expect(properties).not.toHaveProperty('scope');
    expect(properties).not.toHaveProperty('groupId');
  });
});
