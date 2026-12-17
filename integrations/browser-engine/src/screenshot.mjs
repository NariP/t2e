export const MAX_SIDE = 1600,
  MAX_BYTES = 450000,
  MIN_SIDE = 300;

export function pngSize(png) {
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

export async function boundedPng(send) {
  const capture = async (clip) =>
    Buffer.from(
      (
        await send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
          ...(clip ? { clip } : {}),
        })
      ).data,
      "base64",
    );
  let png = await capture(null);
  let [width, height] = pngSize(png);
  if (Math.max(width, height) <= MAX_SIDE && png.length <= MAX_BYTES) return png;
  const viewport = (await send("Page.getLayoutMetrics", {})).cssVisualViewport;
  const cssSide = Math.max(viewport.clientWidth, viewport.clientHeight);
  let target = MAX_SIDE;
  let scale = target / (cssSide * (width / viewport.clientWidth));
  for (let attempt = 0; attempt < 8; attempt++) {
    png = await capture({
      x: viewport.pageX,
      y: viewport.pageY,
      width: viewport.clientWidth,
      height: viewport.clientHeight,
      scale,
    });
    [width, height] = pngSize(png);
    const side = Math.max(width, height);
    if (side > target * 1.02) {
      scale *= target / side;
      continue;
    }
    if (png.length > MAX_BYTES && side > MIN_SIDE) {
      target = Math.max(MIN_SIDE, Math.floor(target * 0.75));
      scale *= target / side;
      continue;
    }
    break;
  }
  return png;
}
