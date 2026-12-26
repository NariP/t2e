import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';

const url = process.env.T2E_GEMINI_MCP_URL, token = process.env.T2E_GEMINI_MCP_TOKEN;
let client: Client | undefined;
if (url && token) {
  client = new Client({name: 't2e-gemini-proxy', version: '1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {requestInit: {headers: {Authorization: `Bearer ${token}`}}}));
}
const server = new Server({name: 't2e', version: '1.0.0'}, {capabilities: {tools: {}}});
server.setRequestHandler(ListToolsRequestSchema, async () => client ? client.listTools() : {tools: []});
server.setRequestHandler(CallToolRequestSchema, async r => {
  if (!client) throw new Error('T2E tools work only in a run that T2E started.');
  return client.callTool(r.params, undefined, {timeout: 30 * 60_000, resetTimeoutOnProgress: true});
});
await server.connect(new StdioServerTransport());
