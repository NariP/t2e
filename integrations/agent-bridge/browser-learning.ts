import {randomUUID} from 'node:crypto';
import type {AppRequest, TaskOutcome} from './types.ts';

const TOOL = 'browser_control';
const target = (org: string) => org ? {org} : {};

export class BrowserLearningBatch {
  #id = randomUUID();
  #organizations = new Set<string>();
  #finished = false;
  observe<T extends {org?: unknown}>(action: string, input: T): T {
    if (action !== TOOL) return input;
    this.#organizations.add(typeof input.org === 'string' ? input.org : '');
    return {...input, learningBatchId: this.#id};
  }
  async finish(status: string, request: AppRequest): Promise<unknown[]> {
    if (this.#finished) return [];
    this.#finished = true;
    return this.each(async org => {
      try {
        return await request(TOOL, {...target(org), action: 'learning_flush', learningBatchId: this.#id, runStatus: status}, 5000);
      } catch {
        return {error: 'Browser learning unavailable; task result unchanged'};
      }
    });
  }
  async closeFinishedTabs(status: string, outcome: TaskOutcome | null | undefined, request: AppRequest): Promise<unknown[]> {
    const complete = status === 'completed' && outcome?.status === 'completed' && outcome.evidence?.length && Array.isArray(outcome.remaining) && !outcome.remaining.length;
    if (!complete) return [];
    return this.each(org => request(TOOL, {...target(org), action: 'finish_session', outcome}, 10000));
  }
  private each<T>(run: (org: string) => Promise<T>): Promise<T[]> {
    return Promise.all([...this.#organizations].map(run));
  }
}
