import { themeColor } from "./theme-color";

export type TiiMood = "idle" | "work" | "talk" | "wave" | "dance";

export type TiiState = {
  mood: TiiMood;
  time: number;
  lookX: number;
  lookY: number;
  hovered: boolean;
  hop: number;
  reduced: boolean;
};

const TAU = Math.PI * 2;
const sin = Math.sin;
const cos = Math.cos;

function blinkProgress(t: number): number {
  const period = 3.6;
  const phase = t % period;
  const duration = 0.18;
  return phase < duration ? sin((phase / duration) * Math.PI) : 0;
}

function buildBodyPath(sway: number): Path2D {
  const p = new Path2D();
  p.moveTo(72, 121);
  p.bezierCurveTo(36, 121, 18, 102, 22, 72);
  p.bezierCurveTo(23, 55, 25, 41, 31, 30);
  p.quadraticCurveTo(38 + sway * 0.4, 38, 46, 51);
  p.bezierCurveTo(56, 33, 66, 18, 77 + sway, 13);
  p.bezierCurveTo(80 + sway * 0.7, 25, 81, 37, 84, 49);
  p.bezierCurveTo(96, 39, 107, 34, 117 - sway * 0.3, 37);
  p.bezierCurveTo(118, 48, 116, 61, 120, 74);
  p.bezierCurveTo(126, 102, 108, 121, 72, 121);
  p.closePath();
  return p;
}

function drawShade(ctx: CanvasRenderingContext2D, sway: number) {
  ctx.fillStyle = themeColor("tii-shade");
  ctx.beginPath();
  ctx.moveTo(76 + sway, 12);
  ctx.bezierCurveTo(84 + sway, 26, 86, 40, 88, 52);
  ctx.bezierCurveTo(100, 41, 110, 36, 119, 38);
  ctx.bezierCurveTo(122, 52, 122, 66, 124, 78);
  ctx.bezierCurveTo(126, 104, 108, 123, 76, 123);
  ctx.bezierCurveTo(98, 116, 112, 99, 110, 74);
  ctx.bezierCurveTo(108, 62, 109, 51, 108, 43);
  ctx.bezierCurveTo(101, 43, 92, 49, 82, 56);
  ctx.bezierCurveTo(79, 44, 77, 29, 71 + sway * 0.6, 15);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(31, 30);
  ctx.quadraticCurveTo(38 + sway * 0.4, 38, 46, 51);
  ctx.lineTo(40, 52);
  ctx.quadraticCurveTo(35, 41, 29, 32);
  ctx.closePath();
  ctx.fill();
}

function drawHighlight(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.globalAlpha = 0.24;
  ctx.fillStyle = themeColor("tii-highlight");
  ctx.beginPath();
  ctx.ellipse(48, 63, 18, 10, -0.45, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawEye(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  side: -1 | 1,
  lookX: number,
  lookY: number,
  blink: number,
  happy: boolean,
  scaleEye: number,
) {
  if (happy) {
    ctx.strokeStyle = themeColor("spirit-ink");
    ctx.lineWidth = 3.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y + 4, 8, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    return;
  }

  if (blink > 0.9) {
    ctx.strokeStyle = themeColor("spirit-ink");
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - 10, y + 1);
    ctx.quadraticCurveTo(x, y + 4, x + 10, y + 1);
    ctx.stroke();
    return;
  }

  const rx = 13.5 * scaleEye;
  const ry = 17.5 * (1 - blink * 0.85) * scaleEye;
  const tilt = side * 0.14;
  const eyePath = new Path2D();
  eyePath.ellipse(x, y, rx, ry, tilt, 0, TAU);

  ctx.save();
  ctx.fillStyle = themeColor("spirit-eye");
  ctx.fill(eyePath);
  ctx.clip(eyePath);

  ctx.fillStyle = themeColor("spirit-ink");
  ctx.beginPath();
  ctx.ellipse(x + lookX, y + lookY, 9.6 * scaleEye, 13.2 * scaleEye, tilt * 0.5, 0, TAU);
  ctx.fill();

  ctx.fillStyle = themeColor("spirit-light");
  ctx.beginPath();
  ctx.arc(x + lookX - 3.2, y + lookY - 4.4, 2.3, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + lookX + 3.4, y + lookY + 3.8, 1.1, 0, TAU);
  ctx.fill();

  ctx.restore();
}

function drawSparkles(ctx: CanvasRenderingContext2D, t: number) {
  ctx.save();
  ctx.fillStyle = themeColor("spirit-star");
  const points: [number, number, number][] = [
    [22, 32, 0],
    [122, 28, 1.9],
    [126, 62, 3.6],
  ];
  for (const [x, y, phase] of points) {
    const pulse = (sin(t * 4.4 + phase) + 1) / 2;
    const r = 1.6 + pulse * 3.2;
    ctx.globalAlpha = 0.35 + pulse * 0.65;
    ctx.beginPath();
    ctx.moveTo(x, y - r * 1.5);
    ctx.quadraticCurveTo(x, y, x + r * 1.5, y);
    ctx.quadraticCurveTo(x, y, x, y + r * 1.5);
    ctx.quadraticCurveTo(x, y, x - r * 1.5, y);
    ctx.quadraticCurveTo(x, y, x, y - r * 1.5);
    ctx.fill();
  }
  ctx.restore();
}

export function drawTiiPet(ctx: CanvasRenderingContext2D, size: number, state: TiiState) {
  const t = state.reduced ? 0 : state.time;
  const hopProgress = state.reduced ? 0 : state.hop;
  const hopLift = hopProgress > 0 ? sin(hopProgress * Math.PI) * 10 : 0;

  let dy = state.reduced ? 0 : sin(t * 2.2) * 2.4;
  let rot = state.reduced ? 0 : sin(t * 1.5) * 0.02;
  let sx = 1;
  let sy = 1;
  let sway = state.reduced ? 0 : sin(t * 2.6) * 1.6;
  let lookX = state.lookX * 3.8;
  let lookY = state.lookY * 3.2;
  let scaleEye = 1;

  if (state.mood === "work" && !state.reduced) {
    dy = -Math.abs(sin(t * 5.2)) * 4.5;
    rot = sin(t * 5.2) * 0.04;
    sway = sin(t * 6.4) * 2.4;
    sx = 1 + cos(t * 10.4) * 0.025;
    sy = 1 - cos(t * 10.4) * 0.025;
  } else if (state.mood === "talk") {
    dy = state.reduced ? 0 : -Math.abs(sin(t * 4.4)) * 5;
    lookY = state.lookY ? lookY : -2.6;
    scaleEye = 1.04;
  } else if ((state.mood === "wave" || state.mood === "dance") && !state.reduced) {
    dy = -Math.abs(sin(t * 5)) * 6;
    rot = sin(t * 5) * 0.08;
    sway = sin(t * 5) * 3;
  } else if (!state.reduced && state.lookX === 0 && state.lookY === 0) {
    lookX = sin(t * 0.9) * 1.8;
    lookY = cos(t * 0.7) * 0.8;
  }

  if (hopProgress > 0) {
    dy -= hopLift;
    const squash = cos(hopProgress * Math.PI * 2) * 0.06;
    sx += squash;
    sy -= squash;
  }

  if (state.hovered) {
    sx *= 1.03;
    sy *= 1.03;
  }

  const blink = state.reduced ? 0 : blinkProgress(t);
  const happy =
    (hopProgress > 0.15 && hopProgress < 0.8) ||
    ((state.mood === "dance" || state.mood === "wave") && !state.reduced && sin(t * 5) > 0.78);

  const scale = size / 144;
  ctx.save();
  ctx.clearRect(0, 0, size, size);
  ctx.scale(scale, scale);

  const shadowFactor = Math.max(0.65, 1 - Math.max(0, -dy) / 28);
  ctx.fillStyle = themeColor("tii-shadow");
  ctx.beginPath();
  ctx.ellipse(72, 129, 36 * shadowFactor, 5.5 * shadowFactor, 0, 0, TAU);
  ctx.fill();

  ctx.translate(72, 86 + dy);
  ctx.rotate(rot);
  ctx.scale(sx, sy);
  ctx.translate(-72, -86);

  const body = buildBodyPath(sway);
  ctx.save();
  ctx.fillStyle = themeColor("tii-body");
  ctx.fill(body);
  ctx.clip(body);
  drawShade(ctx, sway);
  drawHighlight(ctx);
  ctx.restore();

  ctx.fillStyle = themeColor("tii-blush");
  ctx.beginPath();
  ctx.ellipse(38, 101, 6.5, 3.6, 0.1, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(104, 100, 6.5, 3.6, -0.1, 0, TAU);
  ctx.fill();

  drawEye(ctx, 51, 82, -1, lookX, lookY, blink, happy, scaleEye);
  drawEye(ctx, 91, 81, 1, lookX, lookY, blink, happy, scaleEye);

  ctx.restore();

  if (state.mood === "work" && !state.reduced) {
    ctx.save();
    ctx.scale(scale, scale);
    drawSparkles(ctx, t);
    ctx.restore();
  }
}
