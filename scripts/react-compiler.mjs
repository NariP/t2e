import { transformAsync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";

export async function compileReact(file, input) {
  let compiled = 0;
  const skipped = [];
  const logger = {
    logEvent(_, event) {
      if (event.kind === "CompileSuccess") compiled++;
      if (event.kind === "CompileError") {
        const details = event.detail?.options ?? event.detail;
        const location = details?.details?.[0]?.loc ?? details?.loc ?? event.fnLoc;
        skipped.push({
          file,
          line: location?.start?.line ?? 0,
          reason: details?.reason ?? String(event.detail),
        });
      }
    },
  };
  const result = await transformAsync(input, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    sourceMaps: true,
    plugins: [[compiler, { target: "19", logger }]],
  });
  return { compiled, skipped, code: result.code, map: result.map };
}

export function reactCompiler() {
  return {
    name: "t2e-react-compiler",
    enforce: "pre",
    async transform(code, id) {
      if (!id.includes("/src/") || id.includes("/node_modules/") || !/\.tsx?$/u.test(id)) return;
      const result = await compileReact(id, code);
      return result.compiled ? { code: result.code, map: result.map } : undefined;
    },
  };
}
