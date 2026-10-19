import { agentsEndpointSchema } from './config';

it('keeps LEAF discovery opt-in without coercing string flags', () => {
  expect(agentsEndpointSchema.parse({}).leafToolDiscovery).toBe(false);
  expect(agentsEndpointSchema.parse({ leafToolDiscovery: true }).leafToolDiscovery).toBe(true);
  expect(agentsEndpointSchema.safeParse({ leafToolDiscovery: 'true' }).success).toBe(false);
});
