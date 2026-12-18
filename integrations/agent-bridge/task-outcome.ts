import type {OutcomeCounts, OutcomeLesson, TaskOutcome} from './types.ts';

const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const FIELDS = new Set(['action', 'status', 'summary', 'answer', 'evidence', 'remaining', 'evidenceKind', 'basis', 'caveats', 'counts', 'lesson']);
const COUNT_FIELDS = new Set(['found', 'included', 'excluded', 'excludedReason']);
const LESSON_FIELDS = new Set(['key', 'method', 'outcome', 'summary']);
const LESSON_OUTCOMES = new Set(['completed', 'failed', 'fallback']);
const STATUSES = new Set(['completed', 'partial', 'incomplete', 'needs_input']);

function cleanCaveats(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 10 || raw.some(v => !text(v, 300))) {
    throw Error('caveats must be a bounded list of up to 10 items (1 to 300 characters each)');
  }
  const trimmed = raw.map(v => v.trim());
  return trimmed.length ? trimmed : undefined;
}

function cleanCounts(raw: unknown): OutcomeCounts | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('counts must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  const extra = Object.keys(record).filter(key => !COUNT_FIELDS.has(key));
  if (extra.length) throw Error('Unknown counts fields: ' + extra.join(', '));
  const {found, included, excluded, excludedReason} = record;
  if (
    typeof found !== 'number' ||
    typeof included !== 'number' ||
    typeof excluded !== 'number' ||
    !Number.isInteger(found) ||
    !Number.isInteger(included) ||
    !Number.isInteger(excluded) ||
    found < 0 ||
    included < 0 ||
    excluded < 0
  ) {
    throw Error('counts found, included and excluded must be non-negative integers');
  }
  if (found !== included + excluded) {
    throw Error('counts.found must equal counts.included + counts.excluded');
  }
  if (excluded > 0 && !text(excludedReason, 300)) {
    throw Error('counts.excludedReason is required when excluded > 0 (1 to 300 characters)');
  }
  if (excluded === 0 && excludedReason !== undefined && !text(excludedReason, 300)) {
    throw Error('counts.excludedReason needs 1 to 300 characters');
  }
  return {
    found,
    included,
    excluded,
    ...(typeof excludedReason === 'string' && excludedReason.trim() ? {excludedReason: excludedReason.trim()} : {}),
  };
}

function cleanLesson(raw: unknown): OutcomeLesson | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('lesson must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  const extra = Object.keys(record).filter(key => !LESSON_FIELDS.has(key));
  if (extra.length) throw Error('Unknown lesson fields: ' + extra.join(', '));
  if (!text(record.key, 80)) throw Error('lesson.key needs 1 to 80 characters');
  if (!text(record.method, 80)) throw Error('lesson.method needs 1 to 80 characters');
  if (!text(record.summary, 180)) throw Error('lesson.summary needs 1 to 180 characters');
  if (record.outcome !== undefined && (typeof record.outcome !== 'string' || !LESSON_OUTCOMES.has(record.outcome))) {
    throw Error('lesson.outcome must be completed, failed or fallback');
  }
  return {
    key: record.key.trim(),
    method: record.method.trim(),
    ...(typeof record.outcome === 'string' ? {outcome: record.outcome as OutcomeLesson['outcome']} : {}),
    summary: record.summary.trim(),
  };
}

export function taskOutcome(input: Partial<Record<keyof TaskOutcome | 'action', unknown>> | null | undefined): TaskOutcome {
  if (!input || typeof input !== 'object') throw Error('task_result needs a JSON object');
  const extra = Object.keys(input).filter(key => !FIELDS.has(key) || (key === 'action' && input.action !== 'task_result'));
  if (extra.length) throw Error('Unknown task_result fields: ' + extra.join(', '));
  const status = input.status;
  if (typeof status !== 'string' || !STATUSES.has(status)) throw Error('status must be completed, partial, incomplete or needs_input');
  const list = (key: 'evidence' | 'remaining'): string[] => {
    const value = input[key];
    if (!Array.isArray(value) || value.length > 20 || value.some(v => !text(v, 1000))) throw Error(key + ' must be a bounded list of concrete facts');
    return value;
  };
  const evidence = list('evidence'), remaining = list('remaining');
  const kind = input.evidenceKind;
  if (kind !== undefined && kind !== 'direct' && kind !== 'inferred') throw Error('evidenceKind must be direct or inferred');
  if (input.basis !== undefined && !text(input.basis, 500)) throw Error('basis names the source in 1 to 500 characters');
  if (input.answer !== undefined && !text(input.answer, 1000)) throw Error('answer needs 1 to 1000 characters');
  if (input.summary !== undefined && !text(input.summary, 1000)) throw Error('Provide a brief outcome summary');
  const caveats = cleanCaveats(input.caveats);
  const counts = cleanCounts(input.counts);
  const lesson = cleanLesson(input.lesson);
  const labelled: Pick<TaskOutcome, 'evidenceKind' | 'basis' | 'caveats' | 'counts' | 'lesson'> = {
    ...(kind ? {evidenceKind: kind as 'direct' | 'inferred'} : {}),
    ...(input.basis ? {basis: input.basis as string} : {}),
    ...(caveats ? {caveats} : {}),
    ...(counts ? {counts} : {}),
    ...(lesson ? {lesson} : {}),
  };
  if (status === 'partial') {
    if (!input.answer) throw Error('partial needs answer: the answer to the brief question');
    if (!evidence.length) throw Error('partial needs evidence');
    if (!kind || !input.basis) throw Error('partial needs evidenceKind and basis');
    return {status, summary: (input.summary as string | undefined) ?? (input.answer as string), answer: input.answer as string, evidence, remaining, ...labelled, source: 'agent_report'};
  }
  if (!input.summary) throw Error('Provide a brief outcome summary');
  if (status === 'completed' && (!evidence.length || remaining.length)) throw Error('Completion requires evidence and no remaining requested work');
  if (status === 'completed' && !kind) throw Error('completed needs evidenceKind: direct or inferred');
  if (status === 'completed' && !input.basis) throw Error('completed needs basis: the source of the answer');
  if (status !== 'completed' && !remaining.length) throw Error('Name the remaining work or required user input');
  return {status: status as TaskOutcome['status'], summary: input.summary as string, ...(input.answer ? {answer: input.answer as string} : {}), evidence, remaining, ...labelled, source: 'agent_report'};
}
export const outcomeInstructions=`Before your final answer, use T2E task_result with {status:completed|incomplete|needs_input,summary,evidence:[concrete observed results],remaining:[unfinished requested work],evidenceKind:"direct"|"inferred",basis,caveats?:[known verification gaps],counts?:{found,included,excluded,excludedReason?},lesson?:{key,method,outcome?:completed|failed|fallback,summary}}; completed needs evidenceKind and basis. This records your report, not independent verification. Report completed only when ALL requested work is finished and the necessary observed result is available. A normal tool/process exit, saved draft, or publish click is not completion. If an authorized task fails, inspect the cause and use a supported alternative in the SAME run; do not stop with just an explanation when another safe authorized action remains. Never retry unknown publication outcomes. If genuinely blocked, report incomplete/needs_input with the exact blocker and remaining work. Old resumed tools can call help with {action:"task_result",status,summary,evidence,remaining}. New user input invalidates previous reports.`;
