import type {TaskOutcome} from './types.ts';

const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;

export function taskOutcome(input: Partial<Record<keyof TaskOutcome, unknown>> | null | undefined): TaskOutcome {
  const status = input?.status;
  if (!input || (status !== 'completed' && status !== 'incomplete' && status !== 'needs_input')) throw Error('status must be completed, incomplete or needs_input');
  if (!text(input.summary, 1000)) throw Error('Provide a brief outcome summary');
  const list = (key: 'evidence' | 'remaining'): string[] => {
    const value = input[key];
    if (!Array.isArray(value) || value.length > 20 || value.some(v => !text(v, 1000))) throw Error(key + ' must be a bounded list of concrete facts');
    return value;
  };
  const evidence = list('evidence'), remaining = list('remaining');
  if (status === 'completed' && (!evidence.length || remaining.length)) throw Error('Completion requires evidence and no remaining requested work');
  if (status !== 'completed' && !remaining.length) throw Error('Name the remaining work or required user input');
  return {status, summary: input.summary, evidence, remaining, source: 'agent_report'};
}
export const outcomeInstructions=`Before your final answer, use T2E task_result with {status:completed|incomplete|needs_input,summary,evidence:[concrete observed results],remaining:[unfinished requested work]}. This records your report, not independent verification. Report completed only when ALL requested work is finished and the necessary observed result is available. A normal tool/process exit, saved draft, or publish click is not completion. If an authorized task fails, inspect the cause and use a supported alternative in the SAME run; do not stop with just an explanation when another safe authorized action remains. Never retry unknown publication outcomes. If genuinely blocked, report incomplete/needs_input with the exact blocker and remaining work. Old resumed tools can call help with {action:"task_result",status,summary,evidence,remaining}. New user input invalidates previous reports.`;
