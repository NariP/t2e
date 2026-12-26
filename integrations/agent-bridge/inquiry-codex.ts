import {askCodexOnce, oneShotParams} from './codex-oneshot.ts';
import type {RunConfig} from './types.ts';

export async function answerWithCodex(config: RunConfig, env: NodeJS.ProcessEnv, instructions: string) {
  if (!config.codexPath) throw Error('Claude usage limit reached, and the Codex runner was not found.');
  const answer = await askCodexOnce({
    codexPath: config.codexPath, cwd: config.cwd, env, client: 't2e_inquiry',
    params: oneShotParams(config.cwd, instructions),
    input: JSON.stringify(config.packet),
    timeoutMs: 90000,
    requireSubscription: true,
    onToolRequest: 'abort',
    errors: {
      start: 'Could not start the Codex inquiry runner.',
      exit: 'The Codex inquiry run exited.',
      timeout: 'The Codex inquiry timed out.',
      tool: 'Stopped because the inquiry-only run asked for a tool.',
      request: () => Error('Could not handle the Codex inquiry request.'),
      incomplete: () => Error('The Codex inquiry answer did not finish.'),
    },
  });
  return {answer: answer.slice(0, 16000), mode: 'saved-records-no-tools', provider: 'codex'};
}
