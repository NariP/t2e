import type {Ask} from './types.ts';

interface Choice {label: string; value: string}
interface ToolQuestion {question: string; field: string; choices: Choice[]}
type Input = Record<string, unknown>;

function questionRequired(result: unknown): ToolQuestion | null {
  const value = (result as {questionRequired?: Partial<ToolQuestion>} | null)?.questionRequired;
  if (!value || typeof value.question !== 'string' || typeof value.field !== 'string' || !Array.isArray(value.choices)) return null;
  const choices = value.choices.filter((c): c is Choice => typeof c?.label === 'string' && typeof c?.value === 'string');
  return choices.length ? {question: value.question, field: value.field, choices} : null;
}

export async function answerToolQuestion(result: unknown, input: Input, ask: Ask, again: (input: Input) => Promise<unknown>): Promise<{result: unknown; input: Input}> {
  const question = questionRequired(result);
  if (!question) return {result, input};
  const reply = await ask('question', question.question, undefined, [{question: question.question, multiSelect: false, options: question.choices.map(c => ({label: c.label}))}]);
  const chosen = reply.allow ? question.choices.find(c => c.label === reply.answers?.[question.question]) : undefined;
  if (!chosen) return {result: {error: 'The user did not choose. Do not guess and call again.'}, input};
  const next = {...input, [question.field]: chosen.value};
  return {result: await again(next), input: next};
}
