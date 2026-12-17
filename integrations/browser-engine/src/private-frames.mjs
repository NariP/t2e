import { FrameWorld, worldOf } from "./isolated-world.mjs";
import { loginCode } from "./login-code.mjs";
import { privateFields } from "./private-fields.mjs";
import { releaseRemote, withTimeout } from "./runtime.mjs";

const CHANGED = { ok: false, status: "changed" };
const secure = (url) => {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
};

async function frameAt(page, selector) {
  const found = await page.$$(selector);
  try {
    const frame = found.length === 1 ? await found[0].contentFrame() : null;
    return frame?.parentFrame() === page.mainFrame() ? frame : null;
  } finally {
    for (const handle of found) void releaseRemote(handle.dispose());
  }
}

export async function observePrivateFields(page) {
  const found = await worldOf(page).evaluate(privateFields);
  const inside = await Promise.all(
    found.frames.map(async (selector) => {
      try {
        return await withTimeout(
          (async () => {
            const frame = await frameAt(page, selector);
            if (!frame || !secure(frame.url())) return [];
            const world = new FrameWorld(page, frame, selector);
            try {
              const { fields } = await world.evaluate(privateFields);
              return fields.map((field) => ({ ...field, frame: selector }));
            } finally {
              await world.close();
            }
          })(),
          1,
        );
      } catch {
        return [];
      }
    }),
  );
  return [...found.fields, ...inside.flat()].slice(0, 20);
}

export class FrameInputs {
  constructor() {
    this.cards = new Map();
    this.filled = new Map();
  }
  static wants(args) {
    return Boolean(args.frame || args.fields?.some((field) => field.frame));
  }
  has(ticket) {
    return this.cards.has(ticket);
  }
  async prepare(page, args) {
    const specs = args.fields ?? [
      { selector: args.selector, length: args.length, frame: args.frame },
    ];
    const outer = secure(page.url());
    if (!outer) return CHANGED;
    const parts = [];
    for (const [index, { frame: selector, ...spec }] of specs.entries()) {
      let part = parts.find((p) => p.selector === (selector ?? null));
      if (!part) {
        part = { selector: selector ?? null, indexes: [], specs: [] };
        parts.push(part);
      }
      part.indexes.push(index);
      part.specs.push(spec);
    }
    const fields = [];
    const origins = new Set();
    for (const part of parts) {
      if (!part.selector) part.world = worldOf(page);
      else {
        part.frame = await frameAt(page, part.selector);
        part.url = part.frame?.url();
        part.origin = secure(part.url);
        if (!part.origin) return this.#drop(parts, { ok: true, status: "iframe" });
        part.world = new FrameWorld(page, part.frame, part.selector);
        origins.add(part.origin);
      }
      let ready;
      try {
        ready = await part.world.evaluate(loginCode, {
          ...args,
          selector: undefined,
          frame: part.origin,
          fields: part.specs,
        });
      } catch {
        return this.#drop(parts, part.selector ? { ok: true, status: "iframe" } : CHANGED);
      }
      if (ready.status !== "ready") return this.#drop(parts, ready);
      for (const [i, index] of part.indexes.entries())
        fields[index] = { ...ready.fields[i], ...(part.origin && { origin: part.origin }) };
    }
    this.cards.set(args.ticket, { href: page.url(), parts });
    return {
      ok: true,
      status: "ready",
      address: outer,
      frames: [...origins],
      fields,
      length: fields[0].length,
    };
  }
  async #drop(parts, result) {
    for (const { world, selector } of parts) if (selector) await world?.close();
    return result;
  }
  async finish(page, target, args) {
    const card = this.cards.get(args.ticket);
    this.cards.delete(args.ticket);
    if (!card) return CHANGED;
    const { parts, href } = card;
    if (args.action === "code_cancel") {
      for (const { world } of parts) await releaseRemote(world.evaluate(loginCode, args));
      return this.#drop(parts, { ok: true, status: "cancelled" });
    }
    if (page.url() !== href) return this.#drop(parts, CHANGED);
    for (const part of parts)
      if (
        part.selector &&
        (part.frame.url() !== part.url || (await frameAt(page, part.selector)) !== part.frame)
      )
        return this.#drop(parts, CHANGED);
    const worlds = parts.filter((p) => p.selector).map((p) => p.world);
    this.filled.set(target, [...(this.filled.get(target) ?? []), ...worlds]);
    for (const part of parts) {
      const { status } = await part.world.evaluate(loginCode, {
        action: "code_fill",
        ticket: args.ticket,
        frame: part.origin,
        ids: part.indexes,
        values: part.indexes.map((i) => args.values[i]),
      });
      if (status !== "filled") return CHANGED;
    }
    return { ok: true, status: "filled" };
  }
  async each(target, args) {
    const worlds = this.filled.get(target) ?? [];
    return Promise.all(
      worlds.map(async (world) => {
        try {
          return await withTimeout(world.evaluate(loginCode, args), 2);
        } catch (error) {
          if (world.frame.isDetached()) return [];
          throw error;
        }
      }),
    );
  }
  async clear(target) {
    const worlds = this.filled.get(target) ?? [];
    this.filled.delete(target);
    await Promise.all(worlds.map((world) => world.close()));
  }
}
