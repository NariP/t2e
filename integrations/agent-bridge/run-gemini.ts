import {presentApproval} from './approval-presentation.ts';
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {commandDenied, deniedTool, geminiArgs, geminiEvents, softDenied} from './gemini.ts';
import type {GeminiState} from './gemini.ts';
import {ensureGeminiProxy, startGeminiTools} from './gemini-tools.ts';
import {commandWord,contextPrompt,skillNote} from './context.ts';
import {GeminiMemory} from './gemini-memory.ts';
import {attachmentFolders, attachmentText} from './attachments.ts';
import type {Inbound, RunHost} from './run-host.ts';
import {text as t} from './language.ts';

export async function runGemini(host: RunHost) {
  const {emit, appTool, finish, ask, fullContext, cleanEnv} = host;
  const config = host.config;
  const env = cleanEnv();
  const profileDir = config.runnerProfileDirs?.gemini ?? config.runnerProfileDir;
  const offersTools = config.appTools && !config.readOnly && ensureGeminiProxy({profileDir});
  const withAttachments = (text: string) => attachmentText(text, config.attachments, 'listed-by-path');
  const folders = new Set(attachmentFolders(config.attachments));
  const {agyPath} = config;
  if (!agyPath) throw new Error(t("Couldn't find the Gemini runner (agy). Install agy in a terminal, then run it once to sign in.", 'Gemini 실행기(agy)를 찾지 못했어요. 터미널에서 agy를 설치하고 한 번 실행해 로그인해 주세요.'));
  if (config.command) throw new Error(t("Gemini can't run {command}. Remove the slash, or switch to a runner that has the skill.", 'Gemini에서는 {command} 명령을 쓸 수 없어요. /를 빼고 요청하거나, 그 스킬이 있는 실행기로 바꿔 주세요.', {command: commandWord(config)}));
  emit({type: 'context_policy', revision: config.contextRevision, injectedChars: (config.contextUpdate || '').length});
  const memory = new GeminiMemory({
    conversation: config.sessionId || randomUUID(),
    rules: fullContext(),
    request: withAttachments(contextPrompt({...config, conversationHistory: undefined, contextUpdate: undefined})),
    background: config.afterCompaction ?? undefined,
  });
  const waiting: Inbound[] = [];
  const runningSteps = new Set<unknown>();
  const approved: string[] = [];
  let conversation = config.resume, current: ChildProcess | undefined, replying = false, interrupting = false, stopped = false;

  const interrupt = (child: ChildProcess) => { child.kill('SIGINT'); setTimeout(() => child.kill(), 3000).unref(); };
  const takeOver = () => {
    if (!current || stopped || interrupting || !replying || !waiting.length || runningSteps.size) return;
    interrupting = true;
    interrupt(current);
  };
  const end: RunHost["finish"] = (status, error, reason) => {
    for (const message of waiting.splice(0)) host.steerAck(message.id, 'defer');
    return finish(status, error, reason);
  };
  const launch = async (text: string, accepted: Inbound[]) => {
    const tools = offersTools ? await startGeminiTools(appTool) : null;
    if (stopped) { tools?.close(); return end('stopped'); }
    const state: GeminiState = {model: config.model, effort: config.effort};
    let errors = '', ready = false, refused = '';
    for (const message of accepted) for (const folder of attachmentFolders(message.attachments)) folders.add(folder);
    const child = spawn(agyPath, geminiArgs({...config, resume: conversation}, text, {tools: !!tools, commands: approved, folders: [...folders, memory.folder]}), {cwd: config.cwd, env: {...env, ...tools?.env}, stdio: ['ignore', 'pipe', 'pipe']});
    current = child;
    interrupting = false;
    replying = false;
    child.stderr.on('data', (d: Buffer) => {
      const output = String(d); errors = (errors + output).slice(-4000);
      emit({type: 'diagnostic', text: output.slice(-2000)});
      if (softDenied(output)) emit({type: 'activity', text: t('Skipped an action that needs approval', '승인이 필요한 동작을 건너뜀'), detail: output.trim().slice(0, 500)});
    });
    createInterface({input: child.stdout}).on('line', line => {
      for (const event of geminiEvents(line, state)) {
        if (event.type === 'session' && typeof event.id === 'string') {
          conversation = event.id;
          if (!ready) for (const message of accepted) host.steerAck(message.id, 'received');
          ready = true;
        }
        memory.observe(event);
        if (event.type === 'compaction') memory.save();
        emit(event);
        if (event.type === 'compaction') emit({type: 'activity', text: t('Chat compacted', '대화 압축 완료'), detail: 'Gemini checkpoint'});
      }
      const step = toolStep(line);
      replying ||= step !== null;
      if (step?.state === 'ACTIVE') runningSteps.add(step.index);
      else if (step?.command !== undefined) runningSteps.delete(step.index);
      if (step?.refused) refused = step.command ?? '';
      takeOver();
    });
    child.on('error', e => { waiting.unshift(...(ready ? [] : accepted)); end('failed', e.message); });
    child.on('exit', (_, signal) => {
      if (signal && !stopped && !interrupting && !state.result) {
        tools?.close();
        end('failed', t('The runner exited without a result.', '실행기가 완료 결과 없이 종료되었습니다.'), 'execution_interrupted');
      }
    });
    child.on('close', code => {
      if (host.finished) return;
      tools?.close();
      const skipped = !stopped && !interrupting && commandDenied(errors) ? refused : undefined;
      runningSteps.clear();
      if (!ready) waiting.unshift(...accepted);
      const r = state.result;
      if (stopped || (!interrupting && ['CANCELED', 'INTERRUPTED'].includes(r?.status ?? ''))) return end('stopped');
      const succeeded = r?.status === 'SUCCESS';
      if (ready && waiting.length && (succeeded || interrupting)) {
        const next = waiting.splice(0);
        const messages = next.map(message => attachmentText(message.prompt + skillNote(message.skills), message.attachments, 'listed-by-path')).join('\n\n');
        memory.add(messages);
        launch(succeeded ? messages : `${CONTINUE}\n\n${messages}`, next).catch(e => end('failed', String(e)));
        return;
      }
      if (skipped !== undefined) {
        askAboutSkipped(skipped).catch(e => end('failed', String(e)));
        return;
      }
      const denied = r?.response?.trim() ? undefined : deniedTool(errors);
      if (denied) return end('failed', deniedText(denied));
      if (succeeded) {
        if ((config.conversationHistory || config.contextUpdate) && !config.command) emit({type: 'context_received'});
        return end('completed');
      }
      if (!r && !errors.trim()) return end('failed', t('The runner exited without a result.', '실행기가 완료 결과 없이 종료되었습니다.'), 'execution_interrupted');
      end('failed', r?.error || errors.trim().split('\n').slice(-3).join('\n') || t('The Gemini run ended (code {code}).', 'Gemini 실행이 끝났어요 (코드 {code}).', {code: String(code)}));
    });
  };
  const askAboutSkipped = async (command: string) => {
    if (config.overlay) return end('failed', t('Tii Overlay can use only desktop tools.', '티이 오버레이에서는 데스크톱 도구만 사용할 수 있어요.'));
    if (config.readOnly) return end('failed', t("This is a read-only chat, so commands that need approval can't run.", '읽기 전용 대화라 승인이 필요한 명령은 실행할 수 없어요.'));
    if (!command || approved.includes(command)) return end('failed', t("Gemini couldn't run an action that needs approval. Switch to Claude or Codex and try again.", 'Gemini가 승인이 필요한 동작을 실행하지 못했어요. Claude나 Codex로 바꿔서 다시 시도해 주세요.'));
    const answer = await ask('permission', t('Approve a command', '명령 실행 승인'), presentApproval('commandExecution',{command},{cwd:config.cwd}));
    if (stopped) return end('stopped');
    if (answer.allow) {
      approved.push(command);
      return launch(APPROVED, []);
    }
    emit({type: 'message', id: `skipped-${randomUUID()}`, text: t("I didn't run this command because it wasn't approved.\n\n```\n{command}\n```", '승인하지 않아서 이 명령은 실행하지 않았어요.\n\n```\n{command}\n```', {command})});
    end('completed');
  };
  host.acceptInput = message => { waiting.push(message); takeOver(); };
  host.stopAgent = () => { stopped = true; if (current) interrupt(current); };
  host.cleanup = () => { current?.kill(); };
  await launch(withAttachments(contextPrompt(config)), []);
}

interface Step { index?: unknown; state?: string; command?: string; refused?: boolean }

function toolStep(line: string): Step | null {
  let step: any;
  try { step = JSON.parse(line).step_update; } catch { return null; }
  if (step?.step_type === 'agent_response') return {};
  if (step?.step_type !== 'tool') return null;
  const info = step.tool_info ?? {};
  return {
    index: step.step_index,
    state: step.state,
    command: String(info.parameters?.CommandLine ?? ''),
    refused: step.state === 'ERROR' && /denied permission to run command/i.test(info.error?.message ?? ''),
  };
}

function deniedText(tool: string) {
  if (tool === 'write_file') return t('Gemini stopped because it may not write files outside the work folder. Assign the task again with files inside the work folder, or switch to Claude or Codex.', 'Gemini가 작업 폴더 밖에 파일을 쓸 권한이 없어 멈췄어요. 작업 폴더 안의 파일로 다시 맡기거나 Claude, Codex로 바꿔 주세요.');
  if (tool === 'read_file') return t('Gemini stopped because it may not read files outside the work folder. Assign the task again with files inside the work folder, or switch to Claude or Codex.', 'Gemini가 작업 폴더 밖의 파일을 읽을 권한이 없어 멈췄어요. 작업 폴더 안의 파일로 다시 맡기거나 Claude, Codex로 바꿔 주세요.');
  return t('Gemini stopped because it lacks the {tool} permission. Assign the task again with files inside the work folder, or switch to Claude or Codex.', 'Gemini가 {tool} 권한이 없어 멈췄어요. 작업 폴더 안의 파일로 다시 맡기거나 Claude, Codex로 바꿔 주세요.', {tool});
}
const APPROVED = 'The user approved the skipped command. Run that exact command, then continue.';
const CONTINUE = 'Do not repeat finished work. Continue with the new message.';
