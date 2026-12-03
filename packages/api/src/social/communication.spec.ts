import { buildAgentCommunicationInstructions } from './communication';

it('instructs direct #DM without asking the model to call a messaging tool', () => {
  const instructions = buildAgentCommunicationInstructions('Master Agent', {
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(instructions).toContain('"Staff Agent" (Special Agent)');
  expect(instructions).toContain('#DM @<exact colleague name>');
  expect(instructions).toContain('do not call a messaging tool');
  expect(instructions).not.toContain('send_agent_message');
  expect(instructions).toContain('Speak directly and naturally');
  expect(instructions).not.toContain('Output envelope');
});

it('names the server-bound Master recipient alias for a Special Agent', () => {
  const instructions = buildAgentCommunicationInstructions('Staff Agent', {
    role: 'Special Agent',
    canonicalMasterBound: true,
    colleagues: [],
  });
  expect(instructions).toContain('address #DM to "Master Agent"');
  expect(
    buildAgentCommunicationInstructions('LEAF Assistant', {
      role: 'Master Agent',
      canonicalMasterBound: true,
      colleagues: [],
    }),
  ).not.toContain('address #DM to "Master Agent"');
});
