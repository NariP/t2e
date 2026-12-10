import type {Ask} from './types.ts';

interface QuestionInput { questions?: Array<{question: string}> }

export function questionHook(ask: Ask, signal: AbortSignal) {
  return async (event: {tool_name?: string; tool_input?: QuestionInput}, _id?: unknown, options: {signal?: AbortSignal} = {}) => {
    if (event.tool_name !== 'AskUserQuestion') return {};
    const deny = (reason: string) => ({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}});
    if (signal.aborted || options.signal?.aborted) return deny('사용자가 작업을 중단했어요.');
    const input = event.tool_input;
    const questions = input?.questions;
    if (!input || !Array.isArray(questions) || !questions.length) return deny('질문 내용을 확인할 수 없어요.');
    const questionSignal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
    const reply = await ask('question','AskUserQuestion',JSON.stringify(input),questions,undefined,questionSignal);
    if (signal.aborted || options.signal?.aborted || !reply.allow) return deny('사용자가 질문을 취소했어요. 답변을 추측하지 마세요.');
    const answers = reply.answers;
    if (!answers || questions.some(q=>typeof answers[q.question]!=='string'||!answers[q.question].trim()))
      return deny('답변하지 않은 질문이 있어요. 선택한 것으로 간주하지 마세요.');
    return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{...input,answers}}};
  };
}
