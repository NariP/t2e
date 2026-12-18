import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export function killGroup(child, signal = "SIGKILL") {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

export function spawnGroup(t, command, args, options = {}) {
  const child = spawn(command, args, { ...options, detached: true });
  t.after(() => killGroup(child));
  return child;
}

async function settled(closed, ms) {
  const late = Symbol("late");
  const ac = new AbortController();
  const outcome = await Promise.race([
    closed,
    delay(ms, late, { signal: ac.signal }).catch(() => late),
  ]);
  ac.abort();
  return outcome !== late;
}

export async function stopChild(child, closed, timeout = 10000) {
  if (!(await settled(closed, timeout))) {
    killGroup(child, "SIGTERM");
    if (!(await settled(closed, 2000))) killGroup(child);
    await closed;
  }
  killGroup(child);
}
