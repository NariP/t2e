import { type JSX, type KeyboardEvent, useEffect, useLayoutEffect, useRef } from "react";
import {
  SPIRIT_COLORS,
  SPIRIT_TAILS,
  type SpiritLayers,
  type SpiritPose,
  type SpiritState,
  drawSpirit,
  morphPose,
  smoothstep,
  spiritLayers,
  spiritPose,
} from "../lib/bot-spirit";
import "./bot-avatar.css";
import { readStored, watchStored } from "@/lib/stored";

export type BotAvatarSpec = { tail: number; color: string };
export type BotMood =
  | "idle"
  | "think"
  | "work"
  | "wait"
  | "blocked"
  | "done"
  | "fail"
  | "sleep"
  | "paused";
export const BOT_COLORS = SPIRIT_COLORS.map((c) => ({ id: c.id, label: c.label, value: c.body }));
export const BOT_TAILS = SPIRIT_TAILS.map((t) => ({ id: t.id, label: t.label }));

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
const COMBOS = SPIRIT_TAILS.length * SPIRIT_COLORS.length;
const comboOf = (i: number): BotAvatarSpec => ({
  tail: i % SPIRIT_TAILS.length,
  color: (
    SPIRIT_COLORS[Math.floor(i / SPIRIT_TAILS.length) % SPIRIT_COLORS.length] ?? SPIRIT_COLORS[0]
  ).id,
});

export function defaultAvatar(botId: string): BotAvatarSpec {
  return comboOf(hash(String(botId ?? "")) % COMBOS);
}

export function pickAvatar(used: BotAvatarSpec[], seed = ""): BotAvatarSpec {
  const colorUse = new Map<string, number>();
  const tailUse = new Map<number, number>();
  const taken = new Set(used.map((u) => `${u.tail}|${u.color}`));
  for (const u of used) {
    colorUse.set(u.color, (colorUse.get(u.color) ?? 0) + 1);
    tailUse.set(u.tail, (tailUse.get(u.tail) ?? 0) + 1);
  }
  const start = hash(seed) % COMBOS;
  let best: BotAvatarSpec | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (let k = 0; k < COMBOS; k++) {
    const c = comboOf((start + k) % COMBOS);
    const sc =
      (taken.has(`${c.tail}|${c.color}`) ? 1000 : 0) +
      (colorUse.get(c.color) ?? 0) * 10 +
      (tailUse.get(c.tail) ?? 0);
    if (sc < score) {
      score = sc;
      best = c;
    }
  }
  if (!best) throw Error("No avatar combination is available");
  return best;
}

export function normalizeAvatar(value: unknown, botId: string): BotAvatarSpec {
  const d = defaultAvatar(botId);
  if (!value || typeof value !== "object") return d;
  const v = value as Record<string, unknown>;
  const tail =
    typeof v.tail === "number" &&
    Number.isInteger(v.tail) &&
    v.tail >= 0 &&
    v.tail < SPIRIT_TAILS.length
      ? v.tail
      : d.tail;
  const color =
    typeof v.color === "string" && SPIRIT_COLORS.some((c) => c.id === v.color) ? v.color : d.color;
  return { tail, color };
}

const MOTION_KEY = "t2e.bot-motion";
function readMotionPref(): boolean {
  return readStored(MOTION_KEY) !== "off";
}
let motionPref = readMotionPref();
watchStored(MOTION_KEY, (value) => setBotMotionEnabled(value !== "off"));
let reduceMq: MediaQueryList | null = null;
let globalsReady = false;
const all = new Set<Avatar>();
const running = new Set<Avatar>();
let raf = 0;
let io: IntersectionObserver | null = null;
const byEl = new WeakMap<Element, Avatar>();

function motionOn() {
  return motionPref && !reduceMq?.matches;
}

export function setBotMotionEnabled(on: boolean) {
  motionPref = !!on;
  refreshAll();
}

function refreshAll() {
  for (const a of all) a.sync();
  syncTicker();
}

function ensureGlobals() {
  if (globalsReady || typeof window === "undefined") return;
  globalsReady = true;
  try {
    reduceMq = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    reduceMq?.addEventListener?.("change", refreshAll);
  } catch {
    reduceMq = null;
  }
  document.addEventListener("visibilitychange", syncTicker);
  window.addEventListener("focus", syncTicker);
  window.addEventListener("blur", syncTicker);
  if (typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) byEl.get(e.target)?.setVisible(e.isIntersecting);
      syncTicker();
    });
  }
}

let timer = 0;
const focused = () => typeof document === "undefined" || document.hasFocus();
function syncTicker() {
  const want = running.size > 0 && !document.hidden;
  if (!want) {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    return;
  }
  if (timer) {
    clearTimeout(timer);
    timer = 0;
  }
  if (!focused()) {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    return;
  }
  if (!raf) raf = requestAnimationFrame(loop);
}
function loop(now: number) {
  raf = 0;
  for (const a of running) a.frame(now);
  syncTicker();
}

type Props = {
  spec: BotAvatarSpec;
  mood: BotMood;
  size: number;
  idleMinutes?: number;
  waitingMinutes?: number;
  suggestion?: boolean;
  alerts?: number;
};
export const botAvatarStats = { draws: 0 };

function stateOf(p: Props): SpiritState {
  switch (p.mood) {
    case "work":
      return "work";
    case "think":
      return "think";
    case "wait":
      return (p.waitingMinutes ?? 0) >= 10 ? "sweat" : "ask";
    case "blocked":
      return "teary";
    case "done":
      return "done";
    case "fail":
      return "fail";
    case "sleep":
      return (p.alerts ?? 0) > 0 ? "mail" : "sleep";
    case "paused":
      return "sleep";
    default:
      return (p.alerts ?? 0) > 0
        ? "mail"
        : p.suggestion
          ? "question"
          : (p.idleMinutes ?? 0) >= 30
            ? "sleep"
            : "idle";
  }
}
const MORPH = 0.6;

class Avatar {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  p: Props;
  visible: boolean;
  layers: SpiritLayers | null = null;
  state: SpiritState;
  from: { state: SpiritState; at: number } | null = null;
  moment: { state: SpiritState; until: number } | null = null;
  lastTick = 0;
  seed = Math.random() * 10;

  constructor(cv: HTMLCanvasElement, p: Props) {
    ensureGlobals();
    this.cv = cv;
    this.ctx = cv.getContext("2d");
    this.p = p;
    this.state = stateOf(p);
    this.visible = !io;
    all.add(this);
    byEl.set(cv, this);
    io?.observe(cv);
    this.drawAt(0);
    this.sync();
    syncTicker();
  }
  destroy() {
    io?.unobserve(this.cv);
    all.delete(this);
    running.delete(this);
    syncTicker();
  }
  now() {
    return performance.now() / 1000;
  }
  current(): SpiritState {
    return this.moment && this.moment.until > this.now() ? this.moment.state : this.state;
  }
  setState(next: SpiritState) {
    const prev = this.current();
    this.state = next;
    if (prev !== this.current()) this.from = { state: prev, at: this.now() };
  }
  update(p: Props) {
    const was = this.p.mood;
    this.p = p;
    const next = stateOf(p);
    if (was !== "done" && p.mood === "done" && this.big()) this.flash("star", 1.6);
    if (next !== this.state) this.setState(next);
    if (!running.has(this)) this.drawAt(0);
    else if (!focused()) this.drawAt(this.now());
    this.sync();
    syncTicker();
  }
  flash(state: SpiritState, dur: number) {
    const prev = this.current();
    this.moment = { state, until: this.now() + dur };
    this.from = { state: prev, at: this.now() };
  }
  setVisible(v: boolean) {
    this.visible = v;
    this.sync();
  }
  sync() {
    const run = this.visible && motionOn() && all.has(this);
    if (run) running.add(this);
    else if (running.delete(this) || !motionOn()) this.drawAt(0);
  }
  click() {
    if (motionOn()) this.flash("love", 1.8);
  }
  big() {
    return this.p.size >= 64;
  }

  pose(t: number): SpiritPose {
    const s = t + this.seed;
    if (this.moment && this.moment.until <= t) {
      this.from = { state: this.moment.state, at: t };
      this.moment = null;
    }
    const cur = spiritPose(this.current(), s);
    if (!this.from) return cur;
    const f = (t - this.from.at) / MORPH;
    if (f >= 1) {
      this.from = null;
      return cur;
    }
    return morphPose(spiritPose(this.from.state, s), cur, smoothstep(f));
  }
  frame(nowMs: number) {
    const hz = this.big() ? 30 : 20;
    if (nowMs - this.lastTick < 1000 / hz - 4) return;
    this.lastTick = nowMs;
    this.drawAt(nowMs / 1000);
  }
  drawAt(t: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    botAvatarStats.draws++;
    const dpr = Math.max(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
    const n = Math.max(8, Math.round(this.p.size * dpr));
    if (this.cv.width !== n || this.cv.height !== n) {
      this.cv.width = n;
      this.cv.height = n;
    }
    this.layers = spiritLayers(n, this.layers);
    const pose = t === 0 ? spiritPose(this.current(), 0.6) : this.pose(t);
    drawSpirit(ctx, n, this.p.spec, pose, this.layers, this.p.mood === "paused" ? 0.6 : 1);
  }
}

export function BotAvatar(props: {
  spec: BotAvatarSpec;
  mood: BotMood;
  size: number;
  idleMinutes?: number;
  waitingMinutes?: number;
  suggestion?: boolean;
  alerts?: number;
  label?: string;
  onClick?: () => void;
  className?: string;
}): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<Avatar | null>(null);
  const {
    spec,
    mood,
    size,
    idleMinutes,
    waitingMinutes,
    suggestion,
    alerts,
    label,
    onClick,
    className,
  } = props;
  const latest = useRef<Props>({
    spec,
    mood,
    size,
    idleMinutes,
    waitingMinutes,
    suggestion,
    alerts,
  });
  useLayoutEffect(() => {
    latest.current = { spec, mood, size, idleMinutes, waitingMinutes, suggestion, alerts };
  });

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const a = new Avatar(cv, latest.current);
    ctl.current = a;
    return () => {
      a.destroy();
      ctl.current = null;
    };
  }, []);
  const { tail, color } = spec;
  useEffect(() => {
    ctl.current?.update({
      spec: { tail, color },
      mood,
      size,
      idleMinutes,
      waitingMinutes,
      suggestion,
      alerts,
    });
  }, [tail, color, mood, size, idleMinutes, waitingMinutes, suggestion, alerts]);

  const activate = () => {
    ctl.current?.click();
    onClick?.();
  };
  const onKeyDown = onClick
    ? (e: KeyboardEvent<HTMLCanvasElement>) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      }
    : undefined;
  return (
    <canvas
      ref={ref}
      className={["bot-avatar", onClick ? "bot-avatar--button" : "", className || ""]
        .filter(Boolean)
        .join(" ")}
      style={{ width: size, height: size }}
      role={onClick ? "button" : "img"}
      aria-label={label}
      tabIndex={onClick ? 0 : undefined}
      onClick={activate}
      onKeyDown={onKeyDown}
    />
  );
}
