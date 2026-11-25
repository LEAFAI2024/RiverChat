import { buildAgentCommunicationInstructions } from './communication';

it('describes colleagues and natural one-way messaging without an output envelope', () => {
  const instructions = buildAgentCommunicationInstructions('Master Agent', {
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(instructions).toContain('"Staff Agent" (Special Agent)');
  expect(instructions).toContain('send_agent_message tool');
  expect(instructions).toContain('Speak directly and naturally');
  expect(instructions).not.toContain('Output envelope');
  expect(instructions).not.toContain('#DM');
});
