export type Size = { width: number; height: number };

const header = /^((?:\s*%%[^\n]*\n)*\s*(?:flowchart|graph)(?:-elk)?[ \t]+)(TB|TD|BT|LR|RL)\b/u;
const turned: Record<string, string> = { TB: "LR", TD: "LR", BT: "RL", LR: "TD", RL: "BT" };
const narrow = 500;
const verticalGain = 1.25;

export function flowLayouts(source: string): [string, string?] {
  const direction = source.match(header)?.[2];
  if (!direction) return [source];
  const other = source.replace(header, `$1${turned[direction]}`);
  return direction.endsWith("R") || direction.endsWith("L") ? [source, other] : [other, source];
}

export function diagramBox(width: number, viewport: number): Size {
  return { width: Math.max(width, 240), height: Math.min(480, viewport * 0.6) };
}

export function fitScale(size: Size, box: Size) {
  return Math.min(1, box.width / size.width, box.height / size.height);
}

export function bestLayout<T extends Size>(horizontal: T, vertical: T | undefined, box: Size) {
  if (!vertical) return horizontal;
  const gain = box.width < narrow ? 1 : verticalGain;
  return fitScale(vertical, box) > fitScale(horizontal, box) * gain ? vertical : horizontal;
}

export function sizedSvg(svg: string) {
  const root = svg.match(/<svg\b[^>]*>/u)?.[0] ?? "";
  const values = root.match(/viewBox="([^"]+)"/u)?.[1] ?? "";
  const box = values.split(/[\s,]+/u).map(Number);
  const [width, height] = [Math.ceil(box[2] ?? 0), Math.ceil(box[3] ?? 0)];
  if (!(width > 0 && height > 0)) return { svg, width: 0, height: 0 };
  const tag = root
    .replace(/\s(?:width|height)="[^"]*"/gu, "")
    .replace("<svg", `<svg width="${width}" height="${height}"`);
  return { svg: svg.replace(root, tag), width, height };
}
