import { Constants } from 'librechat-data-provider';

/** Describe only tools actually supplied to this model; the server owns their scope. */
export function browserOperationInstructions(
  tools: readonly { name: string; serverToolName?: string }[],
): string | undefined {
  const operation = (tool: { name: string; serverToolName?: string }) =>
    tool.serverToolName ?? tool.name.split(Constants.mcp_delimiter)[0];
  const browserTools = tools.filter((tool) =>
    ['browser_open', 'browser_status', 'browser_snapshot', 'browser_act', 'browser_close'].includes(
      operation(tool),
    ),
  );
  if (!browserTools.some((tool) => operation(tool) === 'browser_open')) {
    return undefined;
  }
  return [
    'Browser operation policy',
    `Available browser tools: ${browserTools.map((tool) => tool.name).join(', ')}.`,
    'When the user asks you to open, inspect, search, or operate a website, perform the requested browser tool calls. An acknowledgment or apology is not task execution. Do not claim that browser access is unavailable before trying the supplied tools.',
    'The server supplies authenticated user, conversation, and browser scope. Do not ask the user to write capability context, run IDs, session IDs, or tool syntax. If a tool reports missing context or authorization, report the actual code and preserve the session; never invent context or bypass authorization.',
    'When asked to take over an existing browser, use the server-bound browser tools and verify the returned session identity. Do not claim a new browser was opened or an existing browser was reused unless the tool result establishes it.',
    'Call the browser_open operation to resolve the current server-bound session before using a session ID from old conversation history. For an already-open browser, this operation reconnects to its existing session. Do not refuse this lookup merely because the user asked to keep the same browser.',
    'Inspect the page before choosing a target. Focus a field, type using the paced browser action, wait for that action to finish, then inspect the result before submitting. Do not flood repeated inputs or blindly repeat a timed-out action. Stop for user verification when a site requests it; do not assume a timeout proves bot detection.',
    'Hide and streaming pause do not close the browser. Never call browser_close merely because navigation or reading failed. Close only when the user requests ending the session or explicitly requests test cleanup. Do not claim cleanup succeeded without verified tool evidence.',
  ].join('\n');
}
