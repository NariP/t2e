import {spawn} from 'node:child_process';
import type {ChildProcessByStdio} from 'node:child_process';
import {createInterface} from 'node:readline';
import type {Interface} from 'node:readline';
import type {Readable, Writable} from 'node:stream';
import {mkdtempSync, mkdirSync, symlinkSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export interface OneShotParams { model?: string; config: {model_reasoning_effort: string; [key: string]: unknown}; [key: string]: unknown }

export function oneShotParams(cwd: string | undefined, instructions: string): OneShotParams {
  return {cwd, ephemeral: true, environments: [], selectedCapabilityRoots: [], dynamicTools: [],
    sandbox: 'read-only', approvalPolicy: 'never', baseInstructions: instructions,
    config: {web_search: 'disabled', project_doc_max_bytes: 0, model_reasoning_effort: 'low',
      features: {shell_tool: false, unified_exec: false, apps: false, plugins: false, remote_plugin: false,
        browser_use: false, browser_use_external: false, in_app_browser: false, multi_agent: false, multi_agent_v2: false,
        memories: false, chronicle: false, view_image: false, code_mode: false, code_mode_host: false, skip_host_skill_discovery: true}}};
}

export interface OneShot {
  codexPath: string;
  cwd?: string;
  env: NodeJS.ProcessEnv;
  client: string;
  params: OneShotParams;
  input: string;
  timeoutMs: number;
  requireSubscription?: boolean;
  onToolRequest: 'abort' | 'refuse';
  errors: {
    start: string; exit: string; timeout: string;
    tool?: string;
    request: (detail?: string) => Error;
    incomplete: (detail: string) => Error;
  };
}

interface Pending { resolve: (value: any) => void; reject: (error: Error) => void }

export async function askCodexOnce(o: OneShot): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 't2e-codex-once-'));
  const home = join(root, 'home');
  mkdirSync(home, {mode: 0o700});
  const codexDir = o.env.CODEX_HOME?.trim();
  if (codexDir) {
    const auth = join(codexDir, 'auth.json');
    if (existsSync(auth)) symlinkSync(auth, join(home, 'auth.json'));
  }
  let child: ChildProcessByStdio<Writable, Readable, null> | undefined, timer: NodeJS.Timeout | undefined, lines: Interface | undefined;
  try {
    const server = child = spawn(o.codexPath, ['app-server', '--listen', 'stdio://'], {cwd: o.cwd, env: {...o.env, CODEX_HOME: home}, stdio: ['pipe', 'pipe', 'ignore']});
    const pending = new Map<number, Pending>();
    let seq = 0, answer = '', reported = '';
    let settle!: {resolve: (answer: string) => void; reject: (error: Error) => void};
    const completed = new Promise<string>((resolve, reject) => { settle = {resolve, reject}; });
    completed.catch(() => {});
    const fail = (error: Error) => { for (const p of pending.values()) p.reject(error); pending.clear(); settle.reject(error); };
    const send = (value: unknown) => server.stdin.write(JSON.stringify(value) + '\n');
    const request = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); send({id, method, params}); });
    lines = createInterface({input: server.stdout});
    lines.on('line', line => {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      if (e.id !== undefined && e.method) {
        send({id: e.id, error: {code: -32601, message: 'This run has no tools or approvals'}});
        if (o.onToolRequest === 'abort') fail(Error(o.errors.tool ?? o.errors.exit));
        return;
      }
      if (e.id !== undefined) {
        const p = pending.get(e.id);
        if (!p) return;
        pending.delete(e.id);
        if (e.error) p.reject(o.errors.request(e.error.message)); else p.resolve(e.result);
        return;
      }
      if (e.method === 'item/completed' && e.params?.item?.type === 'agentMessage') answer = e.params.item.text || answer;
      if (e.method === 'error') reported = e.params?.error?.message || reported;
      if (e.method === 'turn/completed') {
        if (e.params?.turn?.status === 'completed' && answer.trim()) settle.resolve(answer);
        else fail(o.errors.incomplete(e.params?.turn?.error?.message || reported));
      }
    });
    server.on('error', () => fail(Error(o.errors.start)));
    server.on('exit', () => fail(Error(o.errors.exit)));
    timer = setTimeout(() => { fail(Error(o.errors.timeout)); server.kill('SIGTERM'); }, o.timeoutMs);
    await request('initialize', {clientInfo: {name: o.client, version: '1.0'}, capabilities: {experimentalApi: true}});
    send({method: 'initialized', params: {}});
    if (o.requireSubscription) {
      const identity = await request('account/read', {});
      if (identity.account?.type !== 'chatgpt') throw Error('Check the Codex subscription sign-in.');
    }
    const thread = await request('thread/start', o.params);
    await request('turn/start', {threadId: thread.thread.id, environments: [], input: [{type: 'text', text: o.input, text_elements: []}], approvalPolicy: 'never'});
    return await completed;
  } finally {
    clearTimeout(timer);
    lines?.close();
    child?.kill('SIGTERM');
    const running = child;
    if (running && running.exitCode === null) await new Promise<void>(resolve => { running.once('exit', () => resolve()); setTimeout(() => { running.kill('SIGKILL'); resolve(); }, 1500).unref(); });
    try { rmSync(root, {recursive: true, force: true}); } catch {}
  }
}
