import { MATTER_SIGNAL_TOOL, createMatterSignalTool, readMatterSignal } from './signal';

const args = JSON.stringify({
  issues: [
    { title: 'Supplier quote', intentSummary: 'Evaluate a supplier' },
    { title: 'Repair', intentSummary: 'Arrange maintenance' },
  ],
});

it('uses a persisted successful call to derive stable separate issue keys', async () => {
  const output = await createMatterSignalTool().invoke(JSON.parse(args));
  if (typeof output !== 'string') throw new Error('Expected a string tool result');
  const call = { id: 'call-1', name: MATTER_SIGNAL_TOOL, args, output };
  const issues = readMatterSignal(call);
  expect(issues).toEqual(readMatterSignal(call));
  expect(issues).toHaveLength(2);
  expect(issues[0].issueKey).not.toEqual(issues[1].issueKey);
  expect(issues[0].issueKey).toMatch(/^[a-f0-9]{64}$/);
});

it('rejects failed, malformed, or unrelated tool calls', () => {
  expect(() =>
    readMatterSignal({ id: 'call-1', name: MATTER_SIGNAL_TOOL, args, output: 'error' }),
  ).toThrow('MATTER_SIGNAL_INVALID');
  expect(() =>
    readMatterSignal({
      id: 'call-1',
      name: 'other',
      args,
      output: 'MATTER_INTENT_SIGNAL_RECORDED',
    }),
  ).toThrow('MATTER_SIGNAL_INVALID');
  expect(() =>
    readMatterSignal({
      id: 'call-1',
      name: MATTER_SIGNAL_TOOL,
      args: '{',
      output: 'MATTER_INTENT_SIGNAL_RECORDED',
    }),
  ).toThrow('MATTER_SIGNAL_INVALID');
});
