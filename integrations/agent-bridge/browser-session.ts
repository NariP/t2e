import type {AppRequest, TaskOutcome} from './types.ts';

export class BrowserSession {
  async finish(status: string, outcome: TaskOutcome | null | undefined, request: AppRequest): Promise<unknown> {
    if (status !== 'completed' || outcome?.status !== 'completed' || !outcome.evidence?.length || !Array.isArray(outcome.remaining) || outcome.remaining.length) return [];
    return request('browser_session_finish', {outcome});
  }
}
