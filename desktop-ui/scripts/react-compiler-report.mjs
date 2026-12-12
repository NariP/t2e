import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { transformAsync } from "@babel/core";

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return files(join(dir, e.name));
    if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) return [join(dir, e.name)];
    return [];
  });
const skipped = [];
let compiled = 0;
for (const file of files("src")) {
  const logger = {
    logEvent(_, event) {
      if (event.kind === "CompileSuccess") compiled++;
      else if (event.kind === "CompileError")
        skipped.push({
          file,
          line:
            (
              event.detail?.options?.details?.[0]?.loc ??
              event.detail?.options?.loc ??
              event.detail?.loc ??
              event.fnLoc
            )?.start?.line ?? 0,
          reason: (
            event.detail?.options?.reason ??
            event.detail?.reason ??
            String(event.detail)
          ).slice(0, 90),
        });
    },
  };
  await transformAsync(readFileSync(file, "utf8"), {
    filename: file,
    babelrc: false,
    configFile: false,
    code: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [["babel-plugin-react-compiler", { logger }]],
  });
}
if (process.argv.includes("--json")) console.log(JSON.stringify({ compiled, skipped }));
else {
  for (const s of skipped) console.log(`${s.file}:${s.line} ${s.reason}`);
  console.log(`memo됨 ${compiled}, 건너뜀 ${skipped.length}`);
}
