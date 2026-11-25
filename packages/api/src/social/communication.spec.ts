import { buildAgentCommunicationInstructions } from './communication';

it('describes colleagues and natural one-way messaging without an output envelope', () => {
  const instructions = buildAgentCommunicationInstructions('Master Agent', {
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(instructions).toContain('"Staff Agent" (Special Agent)');
  expect(instructions).toContain('send_agent_message');
  expect(instructions).toContain(
    'When a task requires another saved Agent to act or receive findings',
  );
  expect(instructions).toContain('call send_agent_message');
  expect(instructions).toContain('the colleague name in recipient');
  expect(instructions).toContain(
    'A chat response that only describes or announces a handoff does not send it',
  );
  expect(instructions).toContain('Speak directly and naturally');
  expect(instructions).not.toContain('Output envelope');
  expect(instructions).not.toContain('#DM');
});

it('names the server-bound Master recipient alias for a Special Agent', () => {
  const instructions = buildAgentCommunicationInstructions('Staff Agent', {
    role: 'Special Agent',
    canonicalMasterBound: true,
    colleagues: [],
  });
  expect(instructions).toContain('recipient label "Master Agent"');
  expect(instructions).toContain('verifies tenant and view access before sending');
  expect(
    buildAgentCommunicationInstructions('LEAF Assistant', {
      role: 'Master Agent',
      canonicalMasterBound: true,
      colleagues: [],
    }),
  ).not.toContain('recipient label "Master Agent"');
});
