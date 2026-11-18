import { Constants } from 'librechat-data-provider';
import { browserOperationInstructions } from './browser';

it('does not invent browser availability for an agent without browser tools', () => {
  expect(browserOperationInstructions(['search', 'browser_open_unrelated'])).toBeUndefined();
});

it('uses the actual supplied tool names and preserves sessions after failures', () => {
  const open = `browser_open${Constants.mcp_delimiter}Leaf_Browser_Session`;
  const close = `browser_close${Constants.mcp_delimiter}Leaf_Browser_Session`;
  const instructions = browserOperationInstructions([open, close, 'other_tool']);
  expect(instructions).toContain(open);
  expect(instructions).toContain(close);
  expect(instructions).not.toContain('other_tool');
  expect(instructions).toContain(
    'Never call browser_close merely because navigation or reading failed',
  );
  expect(instructions).toContain('Do not ask the user to write capability context');
});
