import type {
  SocialAgentMethods,
  SocialAgentPrincipalMethods,
  SocialAgentRecord,
  SocialMethods,
} from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';

type InstanceMethods = SocialAgentMethods & {
  reserveSocialAgentInstance(input: {
    tenantId: string;
    ownerUserId: string;
    definitionId: string;
    updatedBy: string;
  }): Promise<{
    status: 'created' | 'existing' | 'disabled';
    record: SocialAgentRecord & { definitionId?: string };
  }>;
};
type Authority = { tenantId: string; ownerUserId: string; definitionId: string; nickname: string };
type AgentReads = Pick<InstanceMethods, 'reserveSocialAgentInstance' | 'updateSocialAgent'> & {
  getSocialAgent(input: {
    tenantId: string;
    agentId: string;
  }): Promise<(SocialAgentRecord & { definitionId?: string }) | null>;
};

/** Trusted host must resolve an authenticated owner, current definition-use permission and
 * session on every call. This function does not install a route or authorize a client selector. */
export function createSocialAgentProvisioner(input: {
  resolveAuthority: () => Promise<Authority | null>;
  agents: AgentReads;
  principals: Pick<SocialAgentPrincipalMethods, 'reserve' | 'activate' | 'getActive'>;
  addresses: Pick<SocialMethods, 'reserveSocialHubAddress' | 'getUniqueActiveSocialHubAddress'>;
  openIM: Pick<OpenIMClient, 'ensureUser'>;
}): () => Promise<{
  instanceId: string;
  definitionId: string;
  principalId: string;
  principalType: 'agent';
  openIMUserId: string;
  hubAddress: string;
}> {
  return async (): Promise<{
    instanceId: string;
    definitionId: string;
    principalId: string;
    principalType: 'agent';
    openIMUserId: string;
    hubAddress: string;
  }> => {
    const authority = await input.resolveAuthority();
    if (
      !authority ||
      ![
        authority.tenantId,
        authority.ownerUserId,
        authority.definitionId,
        authority.nickname,
      ].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 255 && v.trim() === v)
    )
      throw new Error('SOCIAL_AGENT_UNAUTHORIZED');
    const expected = Object.freeze({ ...authority });
    async function verify() {
      const current = await input.resolveAuthority();
      if (
        !current ||
        (Object.keys(expected) as (keyof Authority)[]).some((key) => current[key] !== expected[key])
      )
        throw new Error('SOCIAL_AGENT_UNAUTHORIZED');
    }
    const reserved = await input.agents.reserveSocialAgentInstance({
      tenantId: expected.tenantId,
      ownerUserId: expected.ownerUserId,
      definitionId: expected.definitionId,
      updatedBy: expected.ownerUserId,
    });
    const record = reserved.record;
    if (
      reserved.status === 'disabled' ||
      record.tenantId !== expected.tenantId ||
      record.ownerUserId !== expected.ownerUserId ||
      record.definitionId !== expected.definitionId
    )
      throw new Error('SOCIAL_AGENT_UNAUTHORIZED');
    await verify();
    await input.openIM.ensureUser({
      userID: record.openIMUserId,
      nickname: expected.nickname,
      faceURL: '',
    });
    await verify();
    // The opaque address is assigned by this service, not parsed to infer ownership.
    const hubAddress = `agent:${record.openIMUserId}`;
    const address = await input.addresses.reserveSocialHubAddress({
      tenantId: expected.tenantId,
      hubAddress,
      openIMUserId: record.openIMUserId,
      createdBy: expected.ownerUserId,
    });
    if (
      address.status === 'conflict' ||
      address.record.status !== 'active' ||
      address.record.openIMUserId !== record.openIMUserId ||
      address.record.hubAddress !== hubAddress
    )
      throw new Error('SOCIAL_AGENT_ADDRESS_CONFLICT');
    const reverse = await input.addresses.getUniqueActiveSocialHubAddress({
      tenantId: expected.tenantId,
      openIMUserId: record.openIMUserId,
    });
    if (reverse.status !== 'found' || reverse.record.hubAddress !== hubAddress)
      throw new Error('SOCIAL_AGENT_ADDRESS_CONFLICT');
    await verify();
    const current = await input.agents.getSocialAgent({
      tenantId: expected.tenantId,
      agentId: record.agentId,
    });
    if (
      !current ||
      current.ownerUserId !== expected.ownerUserId ||
      current.openIMUserId !== record.openIMUserId ||
      current.state === 'disabled' ||
      current.definitionId !== expected.definitionId
    )
      throw new Error('SOCIAL_AGENT_UNAUTHORIZED');
    if (current.state === 'provisioning') {
      const updated = await input.agents.updateSocialAgent({
        tenantId: expected.tenantId,
        agentId: current.agentId,
        expectedRevision: current.revision,
        state: 'active',
        delegations: current.delegations,
        updatedBy: expected.ownerUserId,
      });
      if (updated !== 'updated') {
        await verify();
        const raced = await input.agents.getSocialAgent({
          tenantId: expected.tenantId,
          agentId: record.agentId,
        });
        if (
          !raced ||
          raced.state !== 'active' ||
          raced.ownerUserId !== expected.ownerUserId ||
          raced.openIMUserId !== record.openIMUserId ||
          raced.definitionId !== expected.definitionId
        )
          throw new Error('SOCIAL_AGENT_ACTIVATION_CONFLICT');
        const racedAddress = await input.addresses.getUniqueActiveSocialHubAddress({
          tenantId: expected.tenantId,
          openIMUserId: record.openIMUserId,
        });
        if (racedAddress.status !== 'found' || racedAddress.record.hubAddress !== hubAddress)
          throw new Error('SOCIAL_AGENT_ADDRESS_CONFLICT');
      }
    }
    await verify();
    const final = await input.agents.getSocialAgent({
      tenantId: expected.tenantId,
      agentId: record.agentId,
    });
    if (
      !final ||
      final.state !== 'active' ||
      final.ownerUserId !== expected.ownerUserId ||
      final.openIMUserId !== record.openIMUserId ||
      final.definitionId !== expected.definitionId
    )
      throw new Error('SOCIAL_AGENT_UNAUTHORIZED');
    const principalSelector = {
      tenantId: expected.tenantId,
      ownerUserId: expected.ownerUserId,
      definitionId: expected.definitionId,
      instanceId: final.agentId,
    };
    const reservedPrincipal = await input.principals.reserve(principalSelector);
    if (
      reservedPrincipal.tenantId !== expected.tenantId ||
      reservedPrincipal.ownerUserId !== expected.ownerUserId ||
      reservedPrincipal.definitionId !== expected.definitionId ||
      reservedPrincipal.instanceId !== final.agentId ||
      reservedPrincipal.openIMUserId !== final.openIMUserId ||
      reservedPrincipal.state === 'revoked'
    )
      throw new Error('SOCIAL_AGENT_PRINCIPAL_CONFLICT');
    if (reservedPrincipal.state === 'pending') {
      await input.principals.activate(principalSelector, reservedPrincipal.revision);
    }
    const activePrincipal = await input.principals.getActive(principalSelector);
    if (
      !activePrincipal ||
      activePrincipal.tenantId !== expected.tenantId ||
      activePrincipal.ownerUserId !== expected.ownerUserId ||
      activePrincipal.definitionId !== expected.definitionId ||
      activePrincipal.instanceId !== final.agentId ||
      activePrincipal.openIMUserId !== final.openIMUserId
    )
      throw new Error('SOCIAL_AGENT_PRINCIPAL_UNAVAILABLE');
    const finalAddress = await input.addresses.getUniqueActiveSocialHubAddress({
      tenantId: expected.tenantId,
      openIMUserId: final.openIMUserId,
    });
    if (finalAddress.status !== 'found' || finalAddress.record.hubAddress !== hubAddress)
      throw new Error('SOCIAL_AGENT_ADDRESS_CONFLICT');
    await verify();
    return {
      instanceId: final.agentId,
      definitionId: expected.definitionId,
      principalId: activePrincipal.principalId,
      principalType: 'agent',
      openIMUserId: final.openIMUserId,
      hubAddress,
    };
  };
}

export type PlatformAgentMapping = {
  tenantId: string;
  agentId: string;
  definitionId: string;
  instanceId: string;
  principalId: string;
  principalType: 'agent';
  ownerId: null;
  openIMUserId: string;
  address: string;
};

/** Registers a saved Agent as its own platform identity. Call only from a trusted service host. */
export function createPlatformSocialAgentProvisioner(input: {
  configuredTenantId: string;
  getSavedAgent: (selector: { tenantId: string; agentId: string }) => Promise<{
    id: string;
    tenantId: string;
    name: string;
  } | null>;
  principals: Pick<
    SocialAgentPrincipalMethods,
    'reservePlatform' | 'activatePlatform' | 'getActivePlatform'
  >;
  addresses: Pick<SocialMethods, 'reserveSocialHubAddress' | 'getUniqueActiveSocialHubAddress'>;
  openIM: Pick<OpenIMClient, 'ensureUser'>;
}) {
  return async (selector: { tenantId: string; agentId: string }): Promise<PlatformAgentMapping> => {
    if (
      !selector ||
      selector.tenantId !== input.configuredTenantId ||
      ![selector.tenantId, selector.agentId].every(
        (value) =>
          typeof value === 'string' &&
          value.length > 0 &&
          value.length <= 255 &&
          value.trim() === value,
      )
    )
      throw new Error('SOCIAL_PLATFORM_AGENT_UNAUTHORIZED');

    const saved = await input.getSavedAgent(selector);
    if (!saved || saved.id !== selector.agentId || saved.tenantId !== selector.tenantId) {
      throw new Error('SOCIAL_PLATFORM_AGENT_NOT_FOUND');
    }

    const reserved = await input.principals.reservePlatform(selector);
    if (
      reserved.tenantId !== selector.tenantId ||
      reserved.definitionId !== selector.agentId ||
      reserved.instanceId !== selector.agentId ||
      reserved.principalId !== selector.agentId ||
      reserved.openIMUserId !== selector.agentId ||
      reserved.ownerUserId !== null ||
      reserved.state === 'revoked'
    )
      throw new Error('SOCIAL_PLATFORM_AGENT_CONFLICT');

    await input.openIM.ensureUser({
      userID: reserved.openIMUserId,
      nickname: saved.name,
      faceURL: '',
    });

    const address = `agent:${selector.agentId}`;
    const reservation = await input.addresses.reserveSocialHubAddress({
      tenantId: selector.tenantId,
      hubAddress: address,
      openIMUserId: reserved.openIMUserId,
      createdBy: 'system:platform-agent',
    });
    if (
      reservation.status === 'conflict' ||
      reservation.record.status !== 'active' ||
      reservation.record.hubAddress !== address ||
      reservation.record.openIMUserId !== reserved.openIMUserId
    )
      throw new Error('SOCIAL_PLATFORM_AGENT_ADDRESS_CONFLICT');

    if (reserved.state === 'pending') {
      await input.principals.activatePlatform(selector, reserved.revision);
    }
    const [active, reverse, stillSaved] = await Promise.all([
      input.principals.getActivePlatform(selector),
      input.addresses.getUniqueActiveSocialHubAddress({
        tenantId: selector.tenantId,
        openIMUserId: reserved.openIMUserId,
      }),
      input.getSavedAgent(selector),
    ]);
    if (
      !active ||
      active.state !== 'active' ||
      active.ownerUserId !== null ||
      active.principalId !== selector.agentId ||
      active.openIMUserId !== selector.agentId ||
      active.principalId !== reserved.principalId ||
      active.openIMUserId !== reserved.openIMUserId ||
      reverse.status !== 'found' ||
      reverse.record.hubAddress !== address ||
      stillSaved?.id !== selector.agentId ||
      stillSaved.tenantId !== selector.tenantId
    )
      throw new Error('SOCIAL_PLATFORM_AGENT_UNAVAILABLE');

    return {
      tenantId: selector.tenantId,
      agentId: selector.agentId,
      definitionId: active.definitionId,
      instanceId: active.instanceId,
      principalId: active.principalId,
      principalType: 'agent',
      ownerId: null,
      openIMUserId: active.openIMUserId,
      address,
    };
  };
}
