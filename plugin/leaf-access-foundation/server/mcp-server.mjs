import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { FoundationError } from './contracts.mjs';
import { createLockerKeyFromRuntime } from './crypto.mjs';
import { buildPluginHealth } from './health.mjs';
import { assertSingleProcessRuntime } from './runtime.mjs';

assertSingleProcessRuntime();
const dataDirectory = process.env.PLUGIN_DATA;
if (typeof dataDirectory !== 'string' || dataDirectory.trim() === '') {
  throw new FoundationError('PLUGIN_DATA_UNAVAILABLE', 'PLUGIN_DATA is required');
}
createLockerKeyFromRuntime();

const server = new Server(
  { name: 'leaf-access-foundation', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'leaf_foundation_health',
      description: 'Read non-sensitive plugin health only. User, tenant, group, role, scope, and capability metadata are never returned by this app-shared tool.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== 'leaf_foundation_health') {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'TOOL_NOT_FOUND' }) }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify(buildPluginHealth()) }] };
});

await server.connect(new StdioServerTransport());
