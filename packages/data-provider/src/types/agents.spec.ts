import type { Agent, AgentCreateParams, AgentUpdateParams } from './agents';
import { agentGitIdentitySchema } from './agents';
import { ArtifactModes } from '../artifacts';

describe('agent artifact contract', () => {
  it('keeps the explicit disabled value on stored, create and update contracts', () => {
    const disabled: [
      Agent['artifacts'],
      AgentCreateParams['artifacts'],
      AgentUpdateParams['artifacts'],
    ] = ['', '', ''];
    expect(disabled).toEqual(['', '', '']);
  });

  it.each(Object.values(ArtifactModes))('retains supported artifact mode %s', (mode) => {
    const enabled: [
      Agent['artifacts'],
      AgentCreateParams['artifacts'],
      AgentUpdateParams['artifacts'],
    ] = [mode, mode, mode];
    expect(enabled).toEqual([mode, mode, mode]);
  });

  it('does not widen artifact contracts to arbitrary strings', () => {
    const stored: 'unsupported' extends NonNullable<Agent['artifacts']> ? true : false = false;
    const create: 'unsupported' extends NonNullable<AgentCreateParams['artifacts']> ? true : false =
      false;
    const update: 'unsupported' extends NonNullable<AgentUpdateParams['artifacts']> ? true : false =
      false;
    expect([stored, create, update]).toEqual([false, false, false]);
  });
});

describe('agentGitIdentitySchema', () => {
  it('accepts ordinary and GitHub App bot commit identities', () => {
    expect(
      agentGitIdentitySchema.safeParse({ name: 'Lia', email: 'lia@librechat.ai' }).success,
    ).toBe(true);
    expect(
      agentGitIdentitySchema.safeParse({
        name: 'Lia',
        email: '328778573+lia-by-librechat[bot]@users.noreply.github.com',
      }).success,
    ).toBe(true);
  });

  it.each([
    'lia-by-librechat[bot]@users.noreply.github.com',
    '328778573+lia-by-librechat[bot]@example.com',
    '328778573+lia-by-librechat[bot]@users.noreply.github.com\nInjected',
  ])('rejects an invalid bot address: %s', (email) => {
    expect(agentGitIdentitySchema.safeParse({ name: 'Lia', email }).success).toBe(false);
  });
});
