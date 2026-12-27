import type { Text } from "@/features/organizations/language";
import { themeColor } from "./theme-color.ts";
type Ctx = CanvasRenderingContext2D;
type Pen = Pick<
  Ctx,
  | "beginPath"
  | "closePath"
  | "fill"
  | "stroke"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "bezierCurveTo"
  | "arc"
>;

type NonEmpty<T> = [T, ...T[]];
export const SPIRIT_TAILS: NonEmpty<{ id: number; draw: (c: Pen) => void }> = [
  {
    id: 0,
    draw: (c) => {
      c.beginPath();
      c.moveTo(14, 38);
      c.bezierCurveTo(20, 52, 36, 52, 46, 50);
      c.lineTo(58, 56);
      c.lineTo(54, 47);
      c.lineTo(61, 44);
      c.lineTo(50, 40);
      c.bezierCurveTo(50, 36, 48, 30, 46, 26);
      c.closePath();
      c.fill();
      c.stroke();
    },
  },
  {
    id: 1,
    draw: (c) => {
      c.beginPath();
      c.moveTo(48, 38);
      c.bezierCurveTo(42, 52, 26, 52, 16, 50);
      c.lineTo(4, 56);
      c.lineTo(8, 47);
      c.lineTo(2, 43);
      c.lineTo(13, 40);
      c.bezierCurveTo(13, 36, 15, 30, 17, 26);
      c.closePath();
      c.fill();
      c.stroke();
    },
  },
  {
    id: 2,
    draw: (c) => {
      c.beginPath();
      c.moveTo(14, 36);
      c.bezierCurveTo(14, 50, 22, 54, 24, 60);
      c.bezierCurveTo(28, 54, 32, 52, 34, 50);
      c.bezierCurveTo(40, 54, 48, 56, 56, 56);
      c.bezierCurveTo(50, 50, 48, 42, 48, 30);
      c.closePath();
      c.fill();
      c.stroke();
    },
  },
  {
    id: 3,
    draw: (c) => {
      c.beginPath();
      c.moveTo(16, 40);
      c.bezierCurveTo(22, 56, 44, 58, 52, 50);
      c.bezierCurveTo(58, 44, 54, 38, 49, 41);
      c.bezierCurveTo(52, 44, 50, 48, 46, 47);
      c.bezierCurveTo(48, 40, 48, 32, 46, 28);
      c.closePath();
      c.fill();
      c.stroke();
    },
  },
  {
    id: 4,
    draw: (c) => {
      c.beginPath();
      c.moveTo(14, 36);
      c.bezierCurveTo(16, 50, 28, 54, 40, 52);
      c.lineTo(52, 60);
      c.lineTo(50, 50);
      c.lineTo(60, 52);
      c.lineTo(54, 44);
      c.lineTo(62, 40);
      c.lineTo(49, 36);
      c.lineTo(47, 26);
      c.closePath();
      c.fill();
      c.stroke();
    },
  },
  {
    id: 5,
    draw: (c) => {
      c.beginPath();
      c.arc(31, 40, 17, 0, 7);
      c.fill();
      c.stroke();
      c.beginPath();
      c.arc(50, 54, 4, 0, 7);
      c.fill();
      c.stroke();
      c.beginPath();
      c.arc(57, 47, 2.4, 0, 7);
      c.fill();
      c.stroke();
    },
  },
];

const SPIRIT_TONES: NonEmpty<{ id: string }> = [
  { id: "pink" },
  { id: "sky" },
  { id: "rose" },
  { id: "coral" },
  { id: "violet" },
  { id: "mint" },
  { id: "yellow" },
  { id: "orange" },
];
export const SPIRIT_COLORS = SPIRIT_TONES.map((c) => ({
  ...c,
  body: `var(--spirit-${c.id})`,
})) as NonEmpty<{ id: string; body: string }>;

function tailLabels(t: Text): string[] {
  return [
    t("Right tail", "오른쪽 꼬리"),
    t("Left tail", "왼쪽 꼬리"),
    t("Forked tail", "두 갈래"),
    t("Curled tail", "말린 꼬리"),
    t("Feather", "깃털"),
    t("Bobble", "방울"),
  ];
}
function colorLabels(t: Text): Record<string, string> {
  return {
    pink: t("Pink", "분홍"),
    sky: t("Sky blue", "하늘"),
    rose: t("Deep pink", "진분홍"),
    coral: t("Coral", "산호"),
    violet: t("Violet", "보라"),
    mint: t("Mint", "민트"),
    yellow: t("Yellow", "노랑"),
    orange: t("Orange", "주황"),
  };
}
export function botTails(t: Text) {
  const labels = tailLabels(t);
  return SPIRIT_TAILS.map((tail) => ({ id: tail.id, label: labels[tail.id] ?? String(tail.id) }));
}
export function botColors(t: Text) {
  const labels = colorLabels(t);
  return SPIRIT_COLORS.map((c) => ({ id: c.id, label: labels[c.id] ?? c.id, value: c.body }));
}

export type SpiritState =
  | "idle"
  | "work"
  | "think"
  | "ask"
  | "done"
  | "fail"
  | "sleep"
  | "love"
  | "star"
  | "dizzy"
  | "sweat"
  | "teary"
  | "question"
  | "mail";
type Closed = "" | "sleep" | "happy" | "heart" | "star" | "spiral" | "teary";
type Fx = "" | "hearts" | "sweat" | "question" | "sparkle" | "mail";
export type SpiritPose = {
  dx: number;
  dy: number;
  rot: number;
  sx: number;
  sy: number;
  wag: number;
  look: [number, number];
  lid: number;
  closed: Closed;
  pupil: number;
  pop: number;
  fx: Fx;
  t: number;
};

const sin = Math.sin;
const TAU = Math.PI * 2;
export const smoothstep = (x: number) => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x * x * (3 - 2 * x);
};
const blink = (t: number, every = 3.4) => {
  const p = t % every;
  const d = 0.22;
  return p < d ? sin((p / d) * Math.PI) : 0;
};
const glance = (t: number, L: NonEmpty<[number, number]>, hold = 2.2): [number, number] => {
  const i = Math.floor(t / hold);
  const f = smoothstep((t - i * hold) / 0.45);
  const a = L[(i + L.length - 1) % L.length] ?? L[0];
  const b = L[i % L.length] ?? L[0];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
};
const base = (t: number): SpiritPose => ({
  dx: 0,
  dy: 0,
  rot: 0,
  sx: 1,
  sy: 1,
  wag: 0,
  look: [0, 0],
  lid: 0,
  closed: "",
  pupil: 1,
  pop: 1,
  fx: "",
  t,
});
const IDLE_LOOK: NonEmpty<[number, number]> = [
  [3, 0.5],
  [-3, 0.5],
  [1, -3],
  [0, 1],
];

export function spiritPose(state: SpiritState, t: number): SpiritPose {
  const p = base(t);
  switch (state) {
    case "idle":
      return {
        ...p,
        dy: sin(t * 2) * 2.2,
        rot: sin(t * 1.3) * 0.04,
        wag: sin(t * 2.4) * 0.12,
        look: glance(t, IDLE_LOOK),
        lid: blink(t),
      };
    case "work":
      return {
        ...p,
        dx: sin(t * 9) * 0.8,
        dy: sin(t * 6) * 1.4,
        rot: sin(t * 4) * 0.07,
        wag: sin(t * 12) * 0.25,
        look: [2.2, 3],
        lid: 0.25 + blink(t, 2.6) * 0.75,
      };
    case "think":
      return {
        ...p,
        dy: sin(t * 1.2) * 1.5,
        rot: sin(t * 0.9) * 0.22,
        wag: sin(t * 1.6) * 0.15,
        look: [sin(t * 0.9) * 2.5, -4],
        lid: blink(t, 4),
      };
    case "ask": {
      const h = Math.abs(sin(t * 3.2));
      const land = 1 - h > 0.8 ? (1 - h) * 0.08 : 0;
      return {
        ...p,
        dy: -h * 6,
        sx: 1 + land,
        sy: 1 - land,
        wag: sin(t * 6) * 0.2,
        lid: blink(t, 2.4),
        pupil: 0.72,
      };
    }
    case "done": {
      const q = (t % 2.6) / 2.6;
      const spin = q < 0.35 ? (1 - Math.cos((q / 0.35) * Math.PI)) / 2 : 1;
      return {
        ...p,
        dy: -sin(Math.min(1, q / 0.35) * Math.PI) * 5,
        rot: spin * TAU,
        wag: sin(t * 8) * 0.2,
        closed: "happy",
      };
    }
    case "fail": {
      const q = t % 2.2;
      const sh = q < 0.6 ? sin(q * 40) * 2.4 * (1 - q / 0.6) : 0;
      return {
        ...p,
        dx: sh,
        dy: 2 + sin(t * 1.4) * 0.8,
        rot: sh * 0.02,
        sy: 0.97,
        wag: -0.15,
        look: [-1.6, 4],
        lid: 0.3,
      };
    }
    case "sleep": {
      const b = sin(t * 1.3);
      return {
        ...p,
        dy: 2 + b * 1.6,
        rot: -0.12 + b * 0.03,
        sx: 1 + b * 0.025,
        sy: 1 - b * 0.025,
        wag: sin(t * 1.3) * 0.08,
        closed: "sleep",
      };
    }
    case "love":
      return {
        ...p,
        dy: sin(t * 2.6) * 1.8,
        rot: sin(t * 1.8) * 0.08,
        wag: sin(t * 5) * 0.2,
        closed: "heart",
        fx: "hearts",
        pop: 1 + Math.max(0, sin(t * 5)) * 0.12,
      };
    case "star":
      return {
        ...p,
        dy: -Math.abs(sin(t * 3)) * 4,
        wag: sin(t * 8) * 0.2,
        closed: "star",
        fx: "sparkle",
        pop: 1 + Math.max(0, sin(t * 6)) * 0.15,
      };
    case "dizzy":
      return {
        ...p,
        dx: sin(t * 2) * 2,
        dy: 1,
        rot: sin(t * 2) * 0.15,
        wag: sin(t * 2) * 0.2,
        closed: "spiral",
      };
    case "sweat":
      return {
        ...p,
        dx: sin(t * 14) * 0.5,
        dy: sin(t * 7),
        wag: sin(t * 12) * 0.2,
        look: [sin(t * 3) * 3, 0.5],
        lid: 0.15,
        pupil: 0.9,
        fx: "sweat",
      };
    case "teary":
      return {
        ...p,
        dy: 2 + sin(t * 1.4) * 0.8,
        rot: -0.06,
        sy: 0.98,
        wag: -0.1,
        look: [0, 1.5],
        lid: 0.1,
        closed: "teary",
        pupil: 0.85,
      };
    case "mail":
      return {
        ...p,
        dy: sin(t * 2.6) * 1.6,
        rot: sin(t * 1.6) * 0.04,
        wag: sin(t * 5) * 0.18,
        look: [0, 3],
        lid: blink(t, 3),
        fx: "mail",
      };
    case "question":
      return {
        ...p,
        dy: sin(t * 2) * 1.5,
        rot: 0.18 + sin(t * 1.5) * 0.04,
        wag: sin(t * 2.4) * 0.12,
        look: [2, -2.5],
        pupil: 0.85,
        fx: "question",
        lid: blink(t, 3),
      };
  }
}

const wrap = (angle: number) => {
  const r = angle % TAU;
  if (r > Math.PI) return r - TAU;
  if (r < -Math.PI) return r + TAU;
  return r;
};
function transitionLid(a: SpiritPose, b: SpiritPose, f: number) {
  if (f < 0.5) return a.lid + (1 - a.lid) * f * 2;
  const target = b.closed ? 1 : b.lid;
  return 1 + (target - 1) * (f - 0.5) * 2;
}

export function morphPose(a: SpiritPose, b: SpiritPose, f: number): SpiritPose {
  const L = (x: number, y: number) => x + (y - x) * f;
  const changing = a.closed !== b.closed;
  return {
    dx: L(a.dx, b.dx),
    dy: L(a.dy, b.dy),
    rot: L(wrap(a.rot), wrap(b.rot)),
    sx: L(a.sx, b.sx),
    sy: L(a.sy, b.sy),
    wag: L(a.wag, b.wag),
    look: [L(a.look[0], b.look[0]), L(a.look[1], b.look[1])],
    lid: changing ? transitionLid(a, b, f) : L(a.lid, b.lid),
    closed: changing && f < 0.5 ? a.closed : b.closed,
    pupil: L(a.pupil, b.pupil),
    pop: L(a.pop, b.pop),
    fx: f < 0.5 ? a.fx : b.fx,
    t: b.t,
  };
}

function parseHexRgb(text: string): [number, number, number] | null {
  if (!text.startsWith("#")) return null;
  const body = text.slice(1);
  if (body.length === 3 || body.length === 4) {
    const c0 = body.charAt(0);
    const c1 = body.charAt(1);
    const c2 = body.charAt(2);
    const r = Number.parseInt(c0 + c0, 16);
    const g = Number.parseInt(c1 + c1, 16);
    const b = Number.parseInt(c2 + c2, 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (body.length === 6 || body.length === 8) {
    const r = Number.parseInt(body.slice(0, 2), 16);
    const g = Number.parseInt(body.slice(2, 4), 16);
    const b = Number.parseInt(body.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

function parseRgb(color: string): [number, number, number] | null {
  const text = color.trim();
  const hex = parseHexRgb(text);
  if (hex) return hex;
  const match = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/iu.exec(text);
  if (!match) return null;
  const r = Number.parseInt(match[1] ?? "", 10);
  const g = Number.parseInt(match[2] ?? "", 10);
  const b = Number.parseInt(match[3] ?? "", 10);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [Math.min(255, r), Math.min(255, g), Math.min(255, b)];
}

function formatHex(rgb: [number, number, number]): string {
  const parts = rgb.map((v) =>
    Math.min(255, Math.max(0, Math.round(v)))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${parts.join("")}`;
}

export function mixColor(a: string, b: string, t: number): string {
  const x = parseRgb(a);
  const y = parseRgb(b);
  if (!x && !y) return a;
  if (!x && y) return formatHex(y);
  if (x && !y) return formatHex(x);
  if (!x || !y) return a;
  const ratio = Math.min(1, Math.max(0, t));
  return formatHex([
    x[0] + (y[0] - x[0]) * ratio,
    x[1] + (y[1] - x[1]) * ratio,
    x[2] + (y[2] - x[2]) * ratio,
  ]);
}

const mix = mixColor;

function bend(c: Ctx, wag: number): Pen {
  const W = (x: number, y: number): [number, number] => {
    const dx = x - 31;
    const dy = y - 30;
    const a = wag * smoothstep((Math.hypot(dx, dy) - 13) / 26);
    const co = Math.cos(a);
    const si = Math.sin(a);
    return [31 + dx * co - dy * si, 30 + dx * si + dy * co];
  };
  return {
    beginPath: () => c.beginPath(),
    closePath: () => c.closePath(),
    fill: () => c.fill(),
    stroke: () => c.stroke(),
    moveTo: (x: number, y: number) => c.moveTo(...W(x, y)),
    lineTo: (x: number, y: number) => c.lineTo(...W(x, y)),
    quadraticCurveTo: (a: number, b: number, x: number, y: number) =>
      c.quadraticCurveTo(...W(a, b), ...W(x, y)),
    bezierCurveTo: (a: number, b: number, d: number, e: number, x: number, y: number) =>
      c.bezierCurveTo(...W(a, b), ...W(d, e), ...W(x, y)),
    arc: (x: number, y: number, r: number, s0: number, s1: number) => {
      const q = W(x, y);
      c.arc(q[0], q[1], r, s0, s1);
    },
  } as Pen;
}

export type SpiritLook = { tail: number; color: string };
export type SpiritLayers = { body: HTMLCanvasElement; shade: HTMLCanvasElement };
const layer = (n: number) => {
  const c = document.createElement("canvas");
  c.width = n;
  c.height = n;
  return c;
};
export function spiritLayers(n: number, prev?: SpiritLayers | null): SpiritLayers {
  if (prev && prev.body.width === n) return prev;
  return { body: layer(n), shade: layer(n) };
}
export function colorOf(id: string) {
  const tone = SPIRIT_TONES.find((c) => c.id === id) ?? SPIRIT_TONES[0];
  return {
    body: themeColor(`spirit-${tone.id}`),
    shade: themeColor(`spirit-${tone.id}-shade`),
  };
}

export function drawSpirit(
  ctx: Ctx,
  n: number,
  look: SpiritLook,
  p: SpiritPose,
  layers: SpiritLayers,
  dim = 1,
) {
  const col = colorOf(look.color);
  const tail = SPIRIT_TAILS[look.tail] ?? SPIRIT_TAILS[0];
  const k = n / 64;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, n, n);
  ctx.globalAlpha = dim;
  ctx.fillStyle = mix(col.body, themeColor("spirit-light"), 0.84);
  ctx.beginPath();
  ctx.arc(n / 2, n / 2, n / 2, 0, TAU);
  ctx.fill();
  const M = (c: Ctx) => {
    c.setTransform(k, 0, 0, k, n / 2 - 32 * k, n / 2 - 35 * k);
    c.translate(31 + p.dx, 32 + p.dy);
    c.rotate(p.rot);
    c.scale(p.sx, p.sy);
    c.translate(-31, -32);
  };
  const body = (c: Ctx, fill: string) => {
    c.fillStyle = fill;
    c.strokeStyle = fill;
    c.lineJoin = "round";
    c.lineWidth = 1.8;
    tail.draw(bend(c, p.wag));
    c.beginPath();
    c.arc(31, 30, 19, 0, TAU);
    c.fill();
  };
  const l = layers.body.getContext("2d");
  const d = layers.shade.getContext("2d");
  if (!l || !d) throw Error("2D canvas is unavailable");
  l.save();
  d.save();
  l.setTransform(1, 0, 0, 1, 0, 0);
  l.globalCompositeOperation = "source-over";
  l.clearRect(0, 0, n, n);
  M(l);
  body(l, col.body);
  l.globalCompositeOperation = "source-atop";
  l.fillStyle = mix(col.body, themeColor("spirit-light"), 0.28);
  l.beginPath();
  l.arc(28, 27, 12, 0, TAU);
  l.fill();
  d.setTransform(1, 0, 0, 1, 0, 0);
  d.globalCompositeOperation = "source-over";
  d.clearRect(0, 0, n, n);
  M(d);
  body(d, col.shade);
  d.globalCompositeOperation = "destination-out";
  d.setTransform(1, 0, 0, 1, -3.2 * k, -3.2 * k);
  const t0 = d.getTransform();
  d.setTransform(t0.multiply(new DOMMatrix([k, 0, 0, k, n / 2 - 32 * k, n / 2 - 35 * k])));
  d.translate(31 + p.dx, 32 + p.dy);
  d.rotate(p.rot);
  d.scale(p.sx, p.sy);
  d.translate(-31, -32);
  body(d, themeColor("spirit-dark"));
  l.setTransform(1, 0, 0, 1, 0, 0);
  l.drawImage(layers.shade, 0, 0);
  d.restore();
  l.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(n / 2, n / 2, n / 2, 0, TAU);
  ctx.clip();
  ctx.drawImage(layers.body, 0, 0);
  M(ctx);
  eyes(ctx, p, layers.body);
  ctx.restore();
  effects(ctx, n, k, p, col.shade);
  ctx.restore();
}

function eyes(c: Ctx, p: SpiritPose, skin: HTMLCanvasElement) {
  for (const s of [-1, 1]) {
    const x = 31 + s * 7.2;
    const y = 31;
    if (p.closed === "heart" || p.closed === "star" || p.closed === "spiral") {
      c.fillStyle = themeColor("spirit-eye");
      c.beginPath();
      c.ellipse(x, y, 6, 9, s * -0.12, 0, TAU);
      c.fill();
      c.save();
      c.translate(x, y + 0.6);
      if (p.closed === "spiral") {
        c.strokeStyle = themeColor("spirit-ink");
        c.lineWidth = 1.5;
        c.lineCap = "round";
        c.beginPath();
        for (let a = 0; a < Math.PI * 5; a += 0.2) {
          const r = 0.3 + a * 0.33;
          const b = a * s + p.t * 4 * s;
          c.lineTo(Math.cos(b) * r, Math.sin(b) * r * 1.3);
        }
        c.stroke();
      } else {
        const k = p.pop * 0.82;
        c.scale(k, k);
        if (p.closed === "heart") {
          c.fillStyle = themeColor("spirit-heart");
          c.beginPath();
          c.moveTo(0, 6);
          c.bezierCurveTo(-9, 0, -6, -8, 0, -3.4);
          c.bezierCurveTo(6, -8, 9, 0, 0, 6);
          c.fill();
          c.fillStyle = themeColor("spirit-light");
          c.beginPath();
          c.arc(-2.6, -2.6, 1.2, 0, TAU);
          c.fill();
        } else {
          const pt = (i: number): [number, number] => {
            const a = -Math.PI / 2 + (i * Math.PI) / 5;
            const r = i % 2 ? 3.9 : 7.4;
            return [Math.cos(a) * r, Math.sin(a) * r];
          };
          const mid = (a: [number, number], b: [number, number]): [number, number] => [
            (a[0] + b[0]) / 2,
            (a[1] + b[1]) / 2,
          ];
          c.fillStyle = themeColor("spirit-star");
          c.beginPath();
          const m0 = mid(pt(9), pt(0));
          c.moveTo(m0[0], m0[1]);
          for (let i = 0; i < 10; i++) {
            const v = pt(i);
            const q = mid(v, pt((i + 1) % 10));
            c.quadraticCurveTo(v[0], v[1], q[0], q[1]);
          }
          c.closePath();
          c.fill();
        }
      }
      c.restore();
      continue;
    }
    if (p.closed === "sleep" || p.closed === "happy") {
      c.strokeStyle = themeColor("spirit-ink");
      c.lineWidth = 2.4;
      c.lineCap = "round";
      c.beginPath();
      if (p.closed === "sleep") c.arc(x, y - 1, 5, Math.PI * 0.2, Math.PI * 0.8);
      else c.arc(x, y + 3, 5, Math.PI * 1.2, Math.PI * 1.8);
      c.stroke();
      continue;
    }
    if (p.lid > 0.97) continue;
    const E = new Path2D();
    E.ellipse(x, y, 6, 9, s * -0.12, 0, TAU);
    c.save();
    c.fillStyle = themeColor("spirit-eye");
    c.fill(E);
    c.clip(E);
    c.fillStyle = themeColor("spirit-ink");
    c.beginPath();
    c.ellipse(x + p.look[0], y + p.look[1], 5 * p.pupil, 7.2 * p.pupil, 0, 0, TAU);
    c.fill();
    if (p.closed === "teary") {
      c.fillStyle = themeColor("spirit-light");
      c.beginPath();
      c.arc(x + p.look[0] - 1.6, y + p.look[1] - 2, 2, 0, TAU);
      c.fill();
      c.beginPath();
      c.arc(x + p.look[0] + 1.6, y + p.look[1] + 2, 1.1, 0, TAU);
      c.fill();
      c.fillStyle = themeColor("spirit-tear");
      c.fillRect(x - 7, y + 4.2, 14, 6);
    } else if (p.pupil < 0.9) {
      c.fillStyle = themeColor("spirit-eye");
      c.beginPath();
      c.arc(x + p.look[0] - 1, y + p.look[1] - 1.8, 1.4, 0, TAU);
      c.fill();
    }
    c.restore();
    if (p.lid > 0) {
      const h = 20 * p.lid + 1;
      c.save();
      c.beginPath();
      c.rect(x - 9, y - 11, 18, h);
      c.clip();
      c.beginPath();
      c.ellipse(x, y, 6.8, 9.8, s * -0.12, 0, TAU);
      c.clip();
      const t = c.getTransform();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(skin, 0, 0);
      c.setTransform(t);
      c.restore();
    }
  }
}

function effects(ctx: Ctx, n: number, k: number, p: SpiritPose, shade: string) {
  if (!p.fx) return;
  const z = p.t;
  ctx.save();
  ctx.setTransform(k, 0, 0, k, n / 2 - 32 * k, n / 2 - 35 * k);
  if (p.fx === "hearts")
    for (let i = 0; i < 2; i++) {
      const q = (z * 0.5 + i * 0.5) % 1;
      const x = 48 - i * 4 + sin(q * 6 + i) * 2;
      const y = 20 - q * 16;
      const r = 2.2 + q * 1.4;
      ctx.globalAlpha = q < 0.75 ? 1 : (1 - q) / 0.25;
      ctx.fillStyle = themeColor("spirit-heart");
      ctx.beginPath();
      ctx.moveTo(x, y + r);
      ctx.bezierCurveTo(x - r * 1.6, y, x - r, y - r * 1.4, x, y - r * 0.5);
      ctx.bezierCurveTo(x + r, y - r * 1.4, x + r * 1.6, y, x, y + r);
      ctx.fill();
    }
  if (p.fx === "sparkle")
    for (const [x, y, ph] of [
      [10, 14, 0],
      [54, 10, 1.7],
      [56, 30, 3.1],
    ] as [number, number, number][]) {
      const q = (sin(z * 4 + ph) + 1) / 2;
      const r = 1 + q * 2.6;
      ctx.globalAlpha = 0.4 + q * 0.6;
      ctx.fillStyle = themeColor("spirit-star");
      ctx.beginPath();
      ctx.moveTo(x, y - r * 1.6);
      ctx.quadraticCurveTo(x, y, x + r * 1.6, y);
      ctx.quadraticCurveTo(x, y, x, y + r * 1.6);
      ctx.quadraticCurveTo(x, y, x - r * 1.6, y);
      ctx.quadraticCurveTo(x, y, x, y - r * 1.6);
      ctx.fill();
    }
  if (p.fx === "sweat") {
    const q = (z * 0.8) % 1;
    const y = 14 + q * 8;
    ctx.globalAlpha = q < 0.8 ? 1 : (1 - q) / 0.2;
    ctx.fillStyle = themeColor("spirit-sweat");
    ctx.beginPath();
    ctx.moveTo(48, y - 4);
    ctx.quadraticCurveTo(51.5, y + 1, 48, y + 2.4);
    ctx.quadraticCurveTo(44.5, y + 1, 48, y - 4);
    ctx.fill();
  }
  if (p.fx === "mail") {
    const w = 20;
    const h = w * 0.7;
    ctx.translate(31 + p.dx, 50 + p.dy + sin(z * 5) * 0.8);
    ctx.rotate(sin(z * 2.6) * 0.08);
    ctx.fillStyle = themeColor("spirit-light");
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, w * 0.12);
    ctx.fill();
    ctx.fillStyle = themeColor("spirit-paper-fold");
    ctx.beginPath();
    ctx.moveTo(-w / 2, h / 2 - 1);
    ctx.lineTo(0, 0);
    ctx.lineTo(w / 2, h / 2 - 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = themeColor("spirit-paper-line");
    ctx.lineWidth = w * 0.06;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 1, -h / 2 + 1);
    ctx.lineTo(0, h * 0.08);
    ctx.lineTo(w / 2 - 1, -h / 2 + 1);
    ctx.stroke();
    const r = w * 0.13;
    const sy = h * 0.08;
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.moveTo(0, sy + r);
    ctx.bezierCurveTo(-r * 1.7, sy, -r, sy - r * 1.4, 0, sy - r * 0.4);
    ctx.bezierCurveTo(r, sy - r * 1.4, r * 1.7, sy, 0, sy + r);
    ctx.fill();
    ctx.fillStyle = themeColor("spirit-badge");
    ctx.beginPath();
    ctx.arc(w / 2 - 1, -h / 2 + 1, w * 0.16, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = themeColor("spirit-light");
    ctx.lineWidth = w * 0.05;
    ctx.stroke();
  }
  if (p.fx === "question") {
    ctx.fillStyle = mix(shade, themeColor("spirit-dark"), 0.2);
    ctx.font = "bold 11px sans-serif";
    ctx.fillText("?", 47, 15 + sin(z * 2) * 1.5);
  }
  ctx.restore();
}
