import { agentsEndpointSchema } from './config';

it('keeps history diagnostics disabled by default', () => {
  expect(agentsEndpointSchema.parse({}).historyDiagnostics).toBeUndefined();
});

it('requires explicit valid conversation identities', () => {
  expect(
    agentsEndpointSchema.safeParse({ historyDiagnostics: { conversationIds: [] } }).success,
  ).toBe(false);
  expect(
    agentsEndpointSchema.safeParse({ historyDiagnostics: { conversationIds: ['all'] } }).success,
  ).toBe(false);
  const conversationIds = ['8f9dda5d-ae4d-4e53-bb49-b753f285f9fd'];
  expect(
    agentsEndpointSchema.parse({ historyDiagnostics: { conversationIds } }).historyDiagnostics,
  ).toEqual({ conversationIds });
});
