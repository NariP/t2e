const renders: { view: string; ms: number }[] = [];
let enabled = false;
let stalls = 0;
let peak = 0;
export const timings = {
  enable(next: boolean) {
    if (enabled === next) return;
    enabled = next;
    renders.length = 0;
    stalls = 0;
    peak = 0;
  },
  start(view: string, active: boolean) {
    return active ? { view, at: performance.now() } : null;
  },
  commit(view: string, start: number, end: number) {
    if (!enabled || !Number.isFinite(end - start) || end < start) return;
    renders.push({ view, ms: Math.round((end - start) * 10) / 10 });
    if (renders.length > 32) renders.shift();
  },
  frame(gap: number) {
    if (!enabled || !Number.isFinite(gap) || gap < 50) return false;
    stalls++;
    peak = Math.max(peak, Math.round(gap));
    return true;
  },
  snapshot() {
    return { renders: [...renders], stalls, peak };
  },
};
