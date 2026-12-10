import {askCodexOnce, oneShotParams} from './codex-oneshot.ts';
import type {RunConfig} from './types.ts';

export async function answerWithCodex(config: RunConfig, env: NodeJS.ProcessEnv, instructions: string) {
  if (!config.codexPath) throw Error('Claude 사용량 한도에 도달했고 Codex 실행기를 찾지 못했어요.');
  const answer = await askCodexOnce({
    codexPath: config.codexPath, cwd: config.cwd, env, client: 't2e_inquiry',
    params: oneShotParams(config.cwd, instructions),
    input: JSON.stringify(config.packet),
    timeoutMs: 90000,
    requireSubscription: true,
    onToolRequest: 'abort',
    errors: {
      start: 'Codex 문의 실행기를 시작하지 못했어요.',
      exit: 'Codex 문의 실행이 종료됐어요.',
      timeout: 'Codex 문의 응답 시간이 초과됐어요.',
      tool: '문의 전용 실행에서 도구를 요청해 중단했어요.',
      request: () => Error('Codex 문의 요청을 처리하지 못했어요.'),
      incomplete: () => Error('Codex 문의 답변을 완료하지 못했어요.'),
    },
  });
  return {answer: answer.slice(0, 16000), mode: 'saved-records-no-tools', provider: 'codex'};
}
