import type { TSpecsConfig } from 'librechat-data-provider';
import { enforcedModelSelectionError, leafModelSelectionError } from './models';

const specs: TSpecsConfig = {
  enforce: true,
  prioritize: true,
  list: [
    {
      name: 'synthetic-managed',
      label: 'Synthetic managed',
      preset: { endpoint: 'openAI', model: 'synthetic-chat' },
    },
  ],
};
const selection = { spec: 'synthetic-managed', endpoint: 'openAI', model: 'synthetic-chat' };

describe('server-owned LEAF model selection; synthetic config values only', () => {
  test('social recipient uses the model of the server configured default agent', () => {
    const agentSpecs = {
      ...specs,
      list: [{ ...specs.list[0], preset: { endpoint: 'agents', agent_id: 'master' } }],
    };
    const request = { endpoint: 'agents', agent_id: 'staff' };
    const approved = { provider: 'openAI', model: 'synthetic-chat' };
    expect(enforcedModelSelectionError(agentSpecs, request, approved, approved)).toBeUndefined();
    expect(
      enforcedModelSelectionError(agentSpecs, request, { ...approved, model: 'other' }, approved),
    ).toBe('LEAF_MODEL_SELECTION_DENIED');
    expect(enforcedModelSelectionError(agentSpecs, request, approved)).toBe(
      'LEAF_MODEL_POLICY_REQUIRED',
    );
  });
  test('native providers do not inherit LEAF policy', () => {
    expect(leafModelSelectionError('local', undefined, selection)).toBeUndefined();
  });
  test.each([
    undefined,
    { ...specs, enforce: false },
    { ...specs, list: [] },
    { ...specs, list: [...specs.list, ...specs.list] },
  ])('missing or ambiguous enforced policy fails closed', (config) => {
    expect(leafModelSelectionError('leaf', config, selection)).toBe('LEAF_MODEL_POLICY_REQUIRED');
  });
  test('the exact server specification and a legacy selection without a spec are accepted', () => {
    expect(leafModelSelectionError('leaf', specs, selection)).toBeUndefined();
    expect(
      leafModelSelectionError('leaf', specs, {
        spec: selection.spec,
        endpoint: selection.endpoint,
      }),
    ).toBeUndefined();
  });
  test.each([
    { ...selection, endpoint: 'anthropic' },
    { ...selection, agent_id: 'unapproved-agent' },
    { ...selection, endpoint: 'agents', agent_id: 'marketplace-agent' },
  ])('request selection cannot override server policy', (input) => {
    expect(leafModelSelectionError('leaf', specs, input)).toBe('LEAF_MODEL_SELECTION_DENIED');
  });
  test('a stale spec selection is canonicalized by the server-owned single-spec policy', () => {
    expect(
      leafModelSelectionError('leaf', specs, { ...selection, spec: 'retired-spec' }),
    ).toBeUndefined();
  });
  test('a stale client model is accepted only with the exact enforced spec and endpoint', () => {
    expect(
      leafModelSelectionError('leaf', specs, { ...selection, model: 'stale-client-model' }),
    ).toBeUndefined();
  });
  test('a stored-agent specification rejects a direct-model selection', () => {
    const agents = {
      ...specs,
      list: [{ ...specs.list[0], preset: { endpoint: 'agents', agent_id: 'synthetic-agent' } }],
    };
    expect(leafModelSelectionError('leaf', agents, selection)).toBe('LEAF_MODEL_SELECTION_DENIED');
  });
});
