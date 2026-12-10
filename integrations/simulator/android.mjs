import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);

export function androidDriver(
  binary,
  run = async (args) =>
    (
      await execute(binary, args, {
        timeout: 12000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "buffer",
      })
    ).stdout,
) {
  async function list() {
    const listing = (await run(["devices", "-l"])).toString();
    return listing.split("\n").flatMap((line) => {
      const match = /^(emulator-\d+)\s+device(?:\s|$)/.exec(line);
      return match
        ? [{ id: match[1], name: /\bmodel:(\S+)/.exec(line)?.[1] ?? match[1], state: "Booted" }]
        : [];
    });
  }
  return {
    list,
    async connect(id) {
      if (!(await list()).some((item) => item.id === id))
        throw new Error("Start an Android virtual device, then refresh.");
      const adb = (...args) => run(["-s", id, ...args]);
      let geometry = null;
      let sequence = 0;
      return {
        capabilities: { touch: true, text: true },
        get geometry() {
          return geometry;
        },
        async frame() {
          const bytes = await adb("exec-out", "screencap", "-p");
          if (
            bytes.length < 24 ||
            !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
          )
            throw new Error("Android returned an invalid frame.");
          const width = bytes.readUInt32BE(16);
          const height = bytes.readUInt32BE(20);
          if (!geometry || width !== geometry.width || height !== geometry.height)
            geometry = { width, height, revision: (geometry?.revision ?? 0) + 1 };
          return { bytes, mime: "image/png", geometry, frameId: ++sequence };
        },
        async act(v, guard) {
          guard();
          const point = (x, y) => {
            if (!geometry || ![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
              throw new Error("Read the screen before sending input.");
            return [
              String(Math.round(x * (geometry.width - 1))),
              String(Math.round(y * (geometry.height - 1))),
            ];
          };
          if (v.action === "tap") await adb("shell", "input", "tap", ...point(v.x, v.y));
          else if (v.action === "swipe")
            await adb("shell", "input", "swipe", ...point(v.x, v.y), ...point(v.toX, v.toY), "320");
          else if (v.action === "home" || v.action === "back")
            await adb(
              "shell",
              "input",
              "keyevent",
              v.action === "home" ? "KEYCODE_HOME" : "KEYCODE_BACK",
            );
          else if (
            v.action === "text" &&
            typeof v.text === "string" &&
            /^[A-Za-z0-9., _-]{1,2000}$/.test(v.text)
          )
            await adb("shell", "input", "text", v.text.replaceAll(" ", "%s"));
          else throw new Error("This input is unsupported by the Android emulator.");
          return { geometry };
        },
        async cancel() {},
        async close() {},
      };
    },
  };
}
