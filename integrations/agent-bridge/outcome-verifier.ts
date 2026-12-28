import { terms } from "./recognition.ts";
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {BridgeEvent, RunConfig, TaskOutcome} from './types.ts';
import {text as t} from './language.ts';

const META_APP_TOOLS = new Set([
  'help',
  'wait',
  'task_result',
  'approval_plan',
  'ui_catalog',
  'ask_secret',
  'memory_save',
  'memory_edit',
  'memory_remove',
  'bot_remember',
  'bot_suggest_change',
]);
const VISUAL_APP_TOOLS = new Set(['browser', 'chrome_profile', 'browser_control', 'desktop']);
const MUTATING_GIT_OPS = new Set(['push', 'commit', 'merge', 'rebase', 'tag', 'reset']);
const WRITE_ACTIVITIES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file']);
const READ_ACTIVITIES = new Set([
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'read_file',
  'grep_search',
  'find_by_name',
  'list_dir',
]);
const DEV_SERVER_CMD = /\b(?:vite|next\s+dev|pnpm\s+(?:run\s+)?dev|npm\s+run\s+dev|storybook\s+dev|cargo\s+tauri\s+dev|python3?\s+-m\s+http\.server)\b/iu;
const VISUAL_CMD = /\b(?:playwright|agent-browser|screencapture)\b/iu;
const EXTERNAL_WRITE_CMD = /\b(?:git\s+push|gh\s+(?:pr|issue|release)\s+(?:create|merge|edit|close|comment)|vercel\s+(?:deploy|--prod)|gcloud\s+\S+\s+deploy|wrangler\s+deploy|flyctl\s+deploy|npm\s+publish|cargo\s+publish)\b/iu;
const RATE_LIMIT_TEXT = new RegExp(terms("rate_limits"), "iu");
const TIMELINE_FILES = ['timeline.json', 'cuts.json', 'cut_timeline.json', 'project.json', 'render_plan.json', 'scenes.json'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.out', 'target']);

interface ScopeExclusions {
  skipVisualOrRender: boolean;
  skipReadback: boolean;
  skipAudioCutCheck: boolean;
}

const NEGATIVE_HEADINGS = new RegExp(String.raw`^#{1,3}\s+(?:${terms("negative_headings")})\b`, "iu");
const VISUAL_EXCLUSIONS = new RegExp([terms("visual_limits"),terms("visual_requests")].join("|"), "iu");
const VISUAL_TOPICS = new RegExp(terms("visual_topics"), "iu");
const READBACK_LIMITS = new RegExp(terms("readback_limits"), "iu");
const READBACK_TOPICS = new RegExp(terms("readback_topics"), "iu");
const VISUAL_LIMITS = new RegExp(terms("visual_limits"), "iu");

function doNotSectionText(raw: string): string {
  const lines = raw.split(/\r?\n/u);
  const collected: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (NEGATIVE_HEADINGS.test(line.trim())) {
      inSection = true;
      continue;
    }
    if (inSection && /^#{1,3}\s+/u.test(line.trim())) {
      inSection = false;
    }
    if (inSection) collected.push(line);
  }
  return collected.join('\n');
}

function detectExclusions(text: string): ScopeExclusions {
  const doNot = doNotSectionText(text);
  const visualDirect = VISUAL_EXCLUSIONS.test(text);
  const visualSection = VISUAL_TOPICS.test(doNot);
  const readbackDirect = READBACK_LIMITS.test(text);
  const readbackSection = READBACK_TOPICS.test(doNot);
  const audioDirect = VISUAL_LIMITS.test(text);
  return {
    skipVisualOrRender: visualDirect || visualSection,
    skipReadback: readbackDirect || readbackSection,
    skipAudioCutCheck: audioDirect,
  };
}

function numericField(item: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const val = item[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
  }
  if (typeof item.start === 'number' && typeof item.end === 'number' && item.end >= item.start) {
    return item.end - item.start;
  }
  return null;
}

function arrayFromJson(parsed: unknown, keys: string[]): Array<Record<string, unknown>> {
  if (Array.isArray(parsed)) {
    return parsed.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'));
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(obj[key])) {
      return obj[key].filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'));
    }
  }
  return [];
}

function readJsonSafe(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

type Truncation = {cut: string; allocated: string; speech: string};

function checkTimingPair(dir: string): Truncation | null {
  const sentenceFile = join(dir, 'sentence_timing.json');
  if (!existsSync(sentenceFile)) return null;
  const sentenceRaw = readJsonSafe(sentenceFile);
  const sentenceRows = arrayFromJson(sentenceRaw, ['sentences', 'segments', 'cuts', 'items']);
  if (!sentenceRows.length) return null;
  const speechByCut = new Map<string, number>();
  for (const [index, row] of sentenceRows.entries()) {
    const cutKey = String(row.cutId ?? row.cut ?? row.id ?? index);
    const dur = numericField(row, ['speechDuration', 'duration', 'durationSec', 'seconds']);
    if (dur !== null) speechByCut.set(cutKey, (speechByCut.get(cutKey) ?? 0) + dur);
  }
  if (!speechByCut.size) return null;
  for (const name of TIMELINE_FILES) {
    const timelinePath = join(dir, name);
    if (!existsSync(timelinePath)) continue;
    const timelineRows = arrayFromJson(readJsonSafe(timelinePath), ['cuts', 'scenes', 'items']);
    if (!timelineRows.length) continue;
    for (const [index, row] of timelineRows.entries()) {
      const cutKey = String(row.cutId ?? row.cut ?? row.id ?? index);
      const speech = speechByCut.get(cutKey);
      if (speech === undefined) continue;
      const allocated = numericField(row, ['allocatedDuration', 'duration', 'durationSec', 'seconds']);
      if (allocated !== null && speech > allocated + 0.05) {
        return {cut: cutKey, allocated: allocated.toFixed(2), speech: speech.toFixed(2)};
      }
    }
  }
  return null;
}

function findTruncatedAudioCut(cwd: string | undefined): Truncation | null {
  if (!cwd || !existsSync(cwd)) return null;
  try {
    const rootHit = checkTimingPair(cwd);
    if (rootHit) return rootHit;
    const entries = readdirSync(cwd, {withFileTypes: true});
    let checked = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      checked += 1;
      if (checked > 12) break;
      const hit = checkTimingPair(join(cwd, entry.name));
      if (hit) return hit;
    }
  } catch {
    return null;
  }
  return null;
}

function parseBashCommand(text: string, detail: string): string {
  if (text !== 'Bash') return text;
  try {
    const parsed = JSON.parse(detail) as {command?: unknown};
    return typeof parsed.command === 'string' ? parsed.command : '';
  } catch {
    return '';
  }
}

function addCaveat(list: string[], item: string): string[] {
  const clean = item.trim().slice(0, 300);
  if (!clean || list.includes(clean) || list.length >= 10) return list;
  return [...list, clean];
}

export type VerifyResult =
  | {ok: true; outcome: TaskOutcome}
  | {ok: false; error: string; code: 'verification_nudge'};

export interface OutcomeVerifier {
  configure(cfg: RunConfig): void;
  resetForSteer(prompt?: string): void;
  observeEvent(event: BridgeEvent): void;
  observeToolResult(result: unknown): void;
  hasObservedEvidence(): boolean;
  verify(outcome: TaskOutcome): VerifyResult;
}

export function createOutcomeVerifier(): OutcomeVerifier {
  let config: RunConfig | undefined;
  let exclusions: ScopeExclusions = {skipVisualOrRender: false, skipReadback: false, skipAudioCutCheck: false};
  let inspectedCount = 0;
  let fileWritten = false;
  let devServerStarted = false;
  let visualInspected = false;
  let externalWrite = false;
  let readAfterExternalWrite = false;
  let rateLimited = false;
  let nudgeCount = 0;

  const resetTurnState = (extraPrompt?: string) => {
    inspectedCount = 0;
    fileWritten = false;
    devServerStarted = false;
    visualInspected = false;
    externalWrite = false;
    readAfterExternalWrite = false;
    rateLimited = false;
    nudgeCount = 0;
    const promptText = [config?.prompt, config?.task, extraPrompt].filter(Boolean).join('\n');
    exclusions = detectExclusions(promptText);
  };

  const observeAppTool = (action: string, args: Record<string, unknown> | undefined) => {
    if (META_APP_TOOLS.has(action)) return;
    inspectedCount += 1;
    const op = String(args?.action ?? args?.operation ?? '');
    if (VISUAL_APP_TOOLS.has(action) && op !== 'close') {
      visualInspected = true;
    }
    if (action === 'dev_servers' && ['start', 'restart', 'ensure'].includes(op)) {
      devServerStarted = true;
      visualInspected = false;
      return;
    }
    if (action === 'terminal' && op === 'run' && DEV_SERVER_CMD.test(String(args?.command ?? ''))) {
      devServerStarted = true;
      visualInspected = false;
      return;
    }
    const isExtWrite =
      (action === 'deployments' && op === 'request') ||
      action === 'run_artifact_action' ||
      (action === 'git' && MUTATING_GIT_OPS.has(op));
    if (isExtWrite) {
      externalWrite = true;
      readAfterExternalWrite = false;
      return;
    }
    if (externalWrite) {
      readAfterExternalWrite = true;
    }
  };

  const observeActivity = (text: string, detail: string, commandId?: unknown, kind?: unknown) => {
    if (RATE_LIMIT_TEXT.test(`${text} ${detail}`)) {
      rateLimited = true;
    }
    if (WRITE_ACTIVITIES.has(text) || kind === 'file_change') {
      fileWritten = true;
      inspectedCount += 1;
      return;
    }
    if (READ_ACTIVITIES.has(text) || (text.startsWith('mcp__') && !text.startsWith('mcp__t2e__'))) {
      inspectedCount += 1;
      if (externalWrite) readAfterExternalWrite = true;
      return;
    }
    if (text === 'Bash' || typeof commandId === 'string') {
      const cmd = parseBashCommand(text, detail);
      inspectedCount += 1;
      if (DEV_SERVER_CMD.test(cmd)) {
        devServerStarted = true;
        visualInspected = false;
      }
      if (VISUAL_CMD.test(cmd)) {
        visualInspected = true;
      }
      if (EXTERNAL_WRITE_CMD.test(cmd)) {
        externalWrite = true;
        readAfterExternalWrite = false;
      } else if (externalWrite) {
        readAfterExternalWrite = true;
      }
    }
  };

  return {
    configure(cfg: RunConfig) {
      config = cfg;
      resetTurnState();
    },
    resetForSteer(prompt?: string) {
      resetTurnState(prompt);
    },
    observeEvent(event: BridgeEvent) {
      if (event.type === 'app_tool' && typeof event.action === 'string') {
        const args = event.args && typeof event.args === 'object' ? (event.args as Record<string, unknown>) : undefined;
        observeAppTool(event.action, args);
        return;
      }
      if (event.type === 'activity') {
        observeActivity(String(event.text ?? ''), String(event.detail ?? ''), event.commandId, event.kind);
        return;
      }
      if (event.type === 'diagnostic' && RATE_LIMIT_TEXT.test(String(event.text ?? ''))) {
        rateLimited = true;
      }
    },
    observeToolResult(result: unknown) {
      if (!result || typeof result !== 'object') return;
      const err = (result as {error?: unknown}).error;
      if (typeof err === 'string' && RATE_LIMIT_TEXT.test(err)) {
        rateLimited = true;
      }
    },
    hasObservedEvidence() {
      return inspectedCount > 0;
    },
    verify(outcome: TaskOutcome): VerifyResult {
      if (outcome.status !== 'completed' && outcome.status !== 'partial') {
        return {ok: true, outcome};
      }
      let next: TaskOutcome = outcome;
      let caveats = [...(outcome.caveats ?? [])];

      if (config?.botChat === true && outcome.status === 'completed' && outcome.evidenceKind === 'direct' && inspectedCount === 0) {
        caveats = addCaveat(caveats, t('Marked as inferred from earlier context and memory because no lookup tool was called this turn.', '이번 턴에 직접 조회 도구를 호출하지 않아 이전 맥락·기억 기반 추정으로 표기됨'));
        next = {...next, evidenceKind: 'inferred', caveats};
      }

      if (outcome.status !== 'completed') {
        return {ok: true, outcome: next};
      }

      const missing: Array<{caveat: string; nudge: string}> = [];
      const truncated = fileWritten && !exclusions.skipAudioCutCheck ? findTruncatedAudioCut(config?.cwd) : null;
      if (truncated) {
        missing.push({
          caveat: t('Cut {cut} is {allocated}s long, shorter than its {speech}s of speech, so the audio is cut off.', '컷 {cut} 할당 길이({allocated}s)가 대사 길이({speech}s)보다 짧아 오디오가 잘림', truncated),
          nudge: `Cut ${truncated.cut} is ${truncated.allocated}s long but its speech runs ${truncated.speech}s, so the audio is cut off.`,
        });
      }
      if (devServerStarted && !visualInspected && !exclusions.skipVisualOrRender) {
        missing.push({caveat: t('The live page was not checked in a browser.', '브라우저 실화면 미검증'), nudge: 'You started a dev server but have not checked the live page in a browser or a screenshot.'});
      }
      if (externalWrite && !readAfterExternalWrite && !exclusions.skipReadback) {
        if (rateLimited) {
          caveats = addCaveat(caveats, t('Skipped the recheck after the change because of a rate limit.', '호출 한도로 변경 후 재조회 생략'));
          next = {...next, ...(caveats.length ? {caveats} : {})};
        } else {
          missing.push({caveat: t('The state after the change was not rechecked.', '변경 후 상태 재조회 미확인'), nudge: 'You changed or deployed something outside but have not rechecked its state.'});
        }
      }

      if (!missing.length) {
        return {ok: true, outcome: caveats.length ? {...next, caveats} : next};
      }

      if (!outcome.caveats?.length && nudgeCount < 1) {
        nudgeCount += 1;
        const promptHint = 'Check once, then call task_result again. If you must skip the check, report again with the limit in caveats:["..."].';
        return {
          ok: false,
          code: 'verification_nudge',
          error: `${missing.map(item => item.nudge).join(' ')} ${promptHint}`,
        };
      }

      if (!outcome.caveats?.length) {
        for (const item of missing) {
          caveats = addCaveat(caveats, item.caveat);
        }
      }
      return {ok: true, outcome: caveats.length ? {...next, caveats} : next};
    },
  };
}
