import {randomUUID} from 'node:crypto';
import type {AppRequest} from './types.ts';

export class BrowserLearningBatch {
  #id = randomUUID();
  #tags = new Set<string>();
  #finished = false;
  observe<T extends {org?: unknown}>(action: string, input: T): T {
    if (!['playwright_browser','browser_control'].includes(action) || typeof input.org !== 'string') return input;
    this.#tags.add(input.org);
    return {...input, learningBatchId: this.#id};
  }
  async finish(status: string, request: AppRequest): Promise<unknown[]> {
    if (this.#finished) return [];
    this.#finished = true;
    return Promise.all([...this.#tags].map(async org => {
      try {
        return await request('playwright_browser', {
          org, backend: 'playwright', action: 'learning_flush', learningBatchId: this.#id, runStatus: status,
        }, 5000);
      } catch {
        return {error: 'Browser learning unavailable; task result unchanged'};
      }
    }));
  }
}

export const browserLearningInstructions = `Browser discovery recovery is shared by Claude and Codex. If find or find_click returns needs_visual_target, it has attached a fresh screen and lists completed steps plus resumeFromStep. Inspect that image, use inspect with image-pixel x/y and its revision to resolve the visible element, then execute only the remaining authorized steps. Do not repeat the same empty semantic search or replay completed writes. For offscreen targets, inspect the relevant scroll container and scroll it; for ambiguous targets, distinguish the item before acting. If a CAPTCHA or permission challenge needs the user, retain that boundary. Use an observed DOM selector when available; plain spans/divs can be inspected at the screenshot point even without button/link roles. Batch known click/wait/assert steps, then observe at branch points. A click or screenshot alone is not success: verify the task's actual result. Verified bounded recipes are queued during this run and adopted after it ends; do not manually flush or claim an improvement before measured reuse. Learned procedures never authorize publication or bypass publication_status.`;
