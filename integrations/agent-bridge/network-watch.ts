import {connect} from 'node:net';
import type {Emit} from './types.ts';

export const OFFLINE = 't2e:network:offline';
export const ONLINE = 't2e:network:online';
export const OFFLINE_FAILURE = 'offline: no internet connection for 30 seconds';
const QUIET_MS = 4_000;
const LIMIT_MS = 30_000;
const CHECK_MS = 2_000;
const CONNECT_MS = 3_000;

type Env = Record<string, string | undefined>;
export interface Endpoint {host: string; port: number}
interface Clock {
  now(): number;
  every(ms: number, run: () => void): () => void;
}

export function endpoint(host: string, env: Env): Endpoint {
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy;
  if (!proxy) return {host, port: 443};
  try {
    const url = new URL(proxy);
    const usual = url.protocol === 'https:' ? 443 : 80;
    return {host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || usual};
  } catch {
    return {host, port: 443};
  }
}

export function reachable({host, port}: Endpoint): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({host, port});
    const settle = (isUp: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(isUp);
    };
    const timer = setTimeout(() => settle(false), CONNECT_MS);
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}

const clock: Clock = {
  now: () => performance.now(),
  every: (ms, run) => {
    const timer = setInterval(run, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
};

export interface NetworkWatch {
  heard(): void;
  stop(): void;
}

export function watchNetwork(
  {isUp, isWorking, emit, giveUp}: {
    isUp: () => Promise<boolean>;
    isWorking: () => boolean;
    emit: Emit;
    giveUp: () => void;
  },
  {now, every}: Clock = clock,
): NetworkWatch {
  let heardAt = now();
  let downSince: number | null = null;
  let isChecking = false;
  let isStopped = false;
  const back = () => {
    if (downSince === null) return;
    downSince = null;
    emit({type: 'activity', text: 'Back online', detail: ONLINE});
  };
  const check = async () => {
    if (isWorking()) heardAt = now();
    if (isChecking || now() - heardAt < QUIET_MS) return;
    isChecking = true;
    const began = now();
    const up = await isUp().catch(() => false);
    isChecking = false;
    if (isStopped || heardAt > began) return;
    if (up) return back();
    if (downSince === null) {
      downSince = began;
      emit({type: 'activity', text: 'Waiting for the internet', detail: OFFLINE});
    }
    if (now() - downSince < LIMIT_MS) return;
    stop();
    giveUp();
  };
  const cancel = every(CHECK_MS, () => void check());
  const stop = () => {
    isStopped = true;
    cancel();
  };
  return {
    heard() {
      if (isStopped) return;
      heardAt = now();
      back();
    },
    stop,
  };
}
