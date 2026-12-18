import { ValueError } from "./runtime.mjs";

export const SELECTOR_FIELDS = new Set(["selector", "selected", "scope", "container", "inputId"]);

export class ExpiredReference extends ValueError {
  constructor(message) {
    super(message);
    this.name = "ExpiredReference";
  }
}

const clone = (value) => structuredClone(value);
const isPlain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class ObservationProtocol {
  constructor() {
    this.revision = null;
    this.target = null;
    this.page = null;
    this.refs = {};
    this.counter = 0;
  }

  resolve(args) {
    const walk = (value, field = null) => {
      if (SELECTOR_FIELDS.has(field) && typeof value === "string" && value.startsWith("@e")) {
        if (!args.revision)
          throw new ValueError(
            "Missing revision: include revision from the observation that returned this @e reference. No action ran; do not replace the reference or guess an argument format.",
          );
        if (
          args.revision !== this.revision ||
          !(value in this.refs) ||
          (args.tabId ?? this.target) !== this.target
        ) {
          throw new ExpiredReference(
            "Element reference expired; read a fresh observation in this conversation",
          );
        }
        return this.refs[value];
      }
      if (Array.isArray(value)) return value.map((item) => walk(item));
      if (isPlain(value))
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
      return value;
    };
    return walk(args);
  }

  encode(state, revision, target, { baseRevision = null } = {}) {
    const previous = this.page;
    let compatible = false;
    if (previous !== null && this.target === target) {
      const oldScope = this.refs[previous.scope] ?? previous.scope ?? null;
      compatible =
        oldScope === (state.scope ?? null) &&
        ["url", "view", "detail"].every((k) => equal(previous[k], state[k]));
    }
    const reverse = compatible
      ? Object.fromEntries(Object.entries(this.refs).map(([k, v]) => [v, k]))
      : {};
    const current = {};
    const walk = (value, field = null) => {
      if (SELECTOR_FIELDS.has(field) && typeof value === "string" && value) {
        let ref = reverse[value];
        if (ref === undefined) {
          this.counter += 1;
          ref = `@e${this.counter}`;
          reverse[value] = ref;
        }
        current[ref] = value;
        return ref;
      }
      if (Array.isArray(value)) return value.map((item) => walk(item));
      if (isPlain(value))
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
      return value;
    };
    const page = walk(clone(state));
    const delta = compatible && baseRevision !== null && baseRevision === this.revision;
    let output = page;
    if (delta)
      output = Object.fromEntries(
        Object.entries(page).filter(([k, v]) => !(k in previous) || !equal(previous[k], v)),
      );
    const observation = { version: 2, mode: delta ? "delta" : "full" };
    if (delta)
      Object.assign(observation, {
        baseRevision: this.revision,
        removedFields: Object.keys(previous)
          .filter((k) => !(k in page))
          .sort(),
      });
    Object.assign(this, { page, revision, target, refs: current });
    return { page: output, observation };
  }
}

export function responseMode(args) {
  const mode = args.response ?? "auto";
  if (!["auto", "full", "delta", "result"].includes(mode))
    throw new ValueError("response must be auto, full, delta or result");
  if (mode === "result" && args.action !== "execute")
    throw new ValueError(
      "response:result is only for execute; it does not issue another observation",
    );
  return mode;
}
