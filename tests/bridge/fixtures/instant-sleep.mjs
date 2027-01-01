import { syncBuiltinESMExports } from "node:module";

const timers = process.getBuiltinModule("node:timers/promises");
timers.setTimeout = (_delay, value, options) =>
  options?.signal?.aborted ? Promise.reject(options.signal.reason) : Promise.resolve(value);
syncBuiltinESMExports();
