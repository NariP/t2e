import type {TaskOutcome} from './types.ts';

const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const FIELDS = new Set(['action', 'status', 'summary', 'answer', 'evidence', 'remaining', 'evidenceKind', 'basis']);
const STATUSES = new Set(['completed', 'partial', 'incomplete', 'needs_input']);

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
  const labelled: Pick<TaskOutcome, 'evidenceKind' | 'basis'> = {...(kind ? {evidenceKind: kind as 'direct' | 'inferred'} : {}), ...(input.basis ? {basis: input.basis as string} : {})};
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
export const outcomeInstructions=`Before your final answer, use T2E task_result with {status:completed|incomplete|needs_input,summary,evidence:[concrete observed results],remaining:[unfinished requested work],evidenceKind:"direct"|"inferred",basis}; completed needs evidenceKind and basis. This records your report, not independent verification. Report completed only when ALL requested work is finished and the necessary observed result is available. A normal tool/process exit, saved draft, or publish click is not completion. If an authorized task fails, inspect the cause and use a supported alternative in the SAME run; do not stop with just an explanation when another safe authorized action remains. Never retry unknown publication outcomes. If genuinely blocked, report incomplete/needs_input with the exact blocker and remaining work. Old resumed tools can call help with {action:"task_result",status,summary,evidence,remaining}. New user input invalidates previous reports.`;
