import { monotonic, releaseRemote } from "./runtime.mjs";

const keyOf = (key) => JSON.stringify(key);

export class SelectorMemory {
  constructor({ clock = monotonic, maxEntries = 64, ttlSeconds = 1800 } = {}) {
    this.entries = new Map();
    this.clock = clock;
    this.maxEntries = maxEntries;
    this.ttlSeconds = ttlSeconds;
  }
  async discard(key) {
    const k = keyOf(key);
    const old = this.entries.get(k);
    this.entries.delete(k);
    if (old) await releaseRemote(old[2].dispose());
  }
  async prune() {
    const t = this.clock();
    for (const [k, [created, page]] of [...this.entries]) {
      if (page.isClosed() || t - created > this.ttlSeconds) await this.discard(JSON.parse(k));
    }
  }
  async remember(key, page, guard, steps) {
    const old = this.entries.get(keyOf(key));
    const memory = await guard.evaluateHandle((g, args) => g.remember(args), {
      previous: old ? old[2] : null,
      steps: steps.map((step) => ({ op: step.op, selector: step.selector })),
    });
    await this.discard(key);
    this.entries.set(keyOf(key), [this.clock(), page, memory]);
    while (this.entries.size > this.maxEntries)
      await this.discard(JSON.parse(this.entries.keys().next().value));
  }
  async hints(key, guard) {
    const memory = this.entries.get(keyOf(key));
    if (!memory) return [];
    let hints;
    try {
      hints = await guard.evaluate((g, m) => g.hints(m), memory[2]);
    } catch {
      hints = [];
    }
    if (!hints?.length) await this.discard(key);
    return hints ?? [];
  }
}
