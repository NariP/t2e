import {createServer} from 'node:http';
import {randomBytes, randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, renameSync, existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {claudeTools} from './app-tools.ts';
import {text as t} from './language.ts';

type AppToolCall = (args: {action: string; input: string}) => Promise<unknown>;
export interface GeminiTools { env: {T2E_GEMINI_MCP_URL: string; T2E_GEMINI_MCP_TOKEN: string}; close: () => void }

export async function startGeminiTools(call: AppToolCall): Promise<GeminiTools> {
  const token = randomBytes(24).toString('hex');
  const server = claudeTools(call).t2e.instance;
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator: () => randomUUID()});
  await server.connect(transport);
  const http = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` || !req.url?.startsWith('/mcp')) { res.writeHead(401).end(); return; }
    let body: unknown;
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { res.writeHead(400).end(); return; }
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((ok, fail) => { http.once('error', fail); http.listen(0, '127.0.0.1', ok); });
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error(t("Couldn't open the T2E tool server.", '티투이 도구 서버를 열지 못했어요.'));
  return {
    env: {T2E_GEMINI_MCP_URL: `http://127.0.0.1:${address.port}/mcp`, T2E_GEMINI_MCP_TOKEN: token},
    close: () => { http.close(); server.close().catch(() => {}); },
  };
}

function defaultConfigFile(profileDir?: string): string {
  if (profileDir?.trim()) return join(profileDir, '.gemini', 'config', 'mcp_config.json');
  const root = process.env.T2E_PROFILE_ROOT?.trim();
  return root
    ? join(root, 'gemini', 'mcp_config.json')
    : join(homedir(), '.gemini/config/mcp_config.json');
}
export function ensureGeminiProxy({nodePath = process.execPath, proxyPath = defaultProxyPath(), profileDir, file}: {nodePath?: string; proxyPath?: string; profileDir?: string; file?: string} = {}): boolean {
  const targetFile = file ?? defaultConfigFile(profileDir);
  if (!existsSync(proxyPath)) return false;
  let config: {mcpServers?: Record<string, {command?: string; args?: string[]; disabled?: boolean}>} = {};
  try { config = JSON.parse(readFileSync(targetFile, 'utf8')); } catch {}
  const servers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
  const want = {command: nodePath, args: [proxyPath], disabled: false};
  const have = servers.t2e;
  if (have && have.command === want.command && have.args?.[0] === proxyPath && !have.disabled) return true;
  config.mcpServers = {...servers, t2e: want};
  mkdirSync(dirname(targetFile), {recursive: true});
  writeFileSync(targetFile + '.tmp', JSON.stringify(config, null, 2));
  renameSync(targetFile + '.tmp', targetFile);
  return true;
}
function defaultProxyPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundled = join(here, 'gemini-mcp-proxy.mjs');
  if (here.endsWith('/bridge')) return join(here, '../src-tauri/resources/gemini-mcp-proxy.mjs');
  return existsSync(bundled) ? bundled : join(here, 'gemini-mcp-proxy.ts');
}
