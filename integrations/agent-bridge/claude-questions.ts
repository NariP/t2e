import type {Ask} from './types.ts';

interface QuestionInput { questions?: Array<{question: string}> }

export function questionHook(ask: Ask, signal: AbortSignal) {
  return async (event: {tool_name?: string; tool_input?: QuestionInput}, _id?: unknown, options: {signal?: AbortSignal} = {}) => {
    if (event.tool_name !== 'AskUserQuestion') return {};
    const deny = (reason: string) => ({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}});
    if (signal.aborted || options.signal?.aborted) return deny('The user stopped the task.');
    const input = event.tool_input;
    const questions = input?.questions;
    if (!input || !Array.isArray(questions) || !questions.length) return deny('The question content could not be read.');
    const questionSignal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
    const reply = await ask('question','AskUserQuestion',JSON.stringify(input),questions,undefined,questionSignal);
    if (signal.aborted || options.signal?.aborted || !reply.allow) return deny('The user canceled the question. Do not guess the answer.');
    const answers = reply.answers;
    if (!answers || questions.some(q=>typeof answers[q.question]!=='string'||!answers[q.question].trim()))
      return deny('Some questions were not answered. Do not treat them as chosen.');
    return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{...input,answers}}};
  };
}
