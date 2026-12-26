import {setTimeout as sleep} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';

export const MAX_WAITS_PER_RUN = 3;
export const MAX_WAIT_SECONDS_PER_RUN = 120;
export interface WaitBudget { calls: number; seconds: number }
export const newWaitBudget = (): WaitBudget => ({calls: 0, seconds: 0});

export const continuationInstructions = `Continue the user's authorized task through verification. A temporary loading page, pending generation, build, or expected wait is not completion. Two ways to wait, chosen by how long: (1) a SHORT pause inside this run (a page that needs a few seconds): T2E wait with seconds (1–60) and reason, then actually query the status or take a fresh snapshot. wait is capped by code at ${MAX_WAITS_PER_RUN} calls and ${MAX_WAIT_SECONDS_PER_RUN} seconds in total per run. (2) ANYTHING longer (another conversation's or task's answer, a background_run command, a generation job, a deploy, a server that must stay up, a slow external page): call T2E wait_for {kind:session|background|generation|time,target?,reason,timeoutMinutes?} and then END your turn. The run ends, the conversation sleeps without using a run seat or tokens, and T2E starts it again with a message that carries the wait receipt (the result) when the awaited thing finishes or the time is up; the registration survives an app restart. Independent pieces (separate investigations, candidates to compare, batches of URLs or files) start together as your own subagents (Claude Agent, Codex sub-agents) in one step or as separate tasks, then ONE wait_for with targets [{kind,target},...] and policy allSettled (or any when the first result is enough). Several bot_run tasks are waited on this way. Never loop on wait for such work and do not restart submissions. Do not finish with a promise to check in N minutes unless you registered wait_for: a final reply without it ends this run and schedules nothing. After wait_for do not report the task as completed (task_result incomplete with what remains). wait is cancelled by Stop/app exit. For old resumed Codex sessions whose enum lacks wait or wait_for, use help with {action:"wait",seconds,reason} or {action:"wait_for",kind,target?,reason,timeoutMinutes?}; this executes the same tool. On a stale browser observation, read the SAME selected tab again and reassess before acting. Do not blindly replay an uncertain write. On an actual blocker (denied permission, user authentication, lost connection, ambiguous side effects, or repeated errors), state what remains and the required action accurately; do not claim completion or keep retrying indefinitely. User stop/cancellation overrides continuation. Never broaden task scope or permissions to keep running.`;

import type {Emit} from './types.ts';
import {text as t} from './language.ts';

export async function waitForRecheck(args: {seconds?: unknown; reason?: unknown}, signal: AbortSignal, activity: Emit, budget: WaitBudget = newWaitBudget()) {
  const {seconds, reason} = args;
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 60 ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 200) {
    return {error:'seconds must be an integer from 1 to 60, and reason must state the recheck purpose in 1 to 200 characters.'};
  }
  if (signal.aborted) return {error:'The task was stopped, so the recheck wait was canceled.',cancelled:true};
  if (budget.calls >= MAX_WAITS_PER_RUN || budget.seconds + seconds > MAX_WAIT_SECONDS_PER_RUN) {
    return {error:`wait allows ${MAX_WAITS_PER_RUN} calls and ${MAX_WAIT_SECONDS_PER_RUN} seconds in total per run (used so far: ${budget.calls} calls, ${budget.seconds} seconds). To wait longer, register what to wait for with wait_for {kind:session|background|generation|time,target?,reason,timeoutMinutes?} and end your reply. T2E wakes this chat again when it is done.`,useInstead:'wait_for'};
  }
  budget.calls += 1; budget.seconds += seconds;
  const started = performance.now();
  activity({type:'activity',text:t('Rechecking in {seconds}s…','{seconds}초 뒤 재확인 대기',{seconds}),detail:reason,idle:true});
  try { await sleep(seconds * 1000, undefined, {signal}); }
  catch (error) {
    if (!(error instanceof Error) || error.name !== 'AbortError') throw error;
    return {error:'The task was stopped, so the recheck wait was canceled.',cancelled:true};
  }
  activity({type:'activity',text:t('Done waiting · Rechecking the status','대기 종료 · 상태 재확인'),detail:reason,idle:false});
  return {waitedSeconds:(performance.now()-started)/1000,next:'Inspect the existing job or page now. This timer has not checked or completed it.'};
}
