import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freezeClock } from "../support/ui-clock.mjs";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { buildFixtureBinary, cleanup, host, hostClock } from "./fixture-host.mjs";

let bundle;
export const desktopCode = () => {
  bundle ??= buildDesktop();
  return bundle;
};

export async function openApp(
  t,
  {
    sections = {},
    language,
    env = {},
    path,
    root,
    visible,
    commands = {},
    bundle,
    storage,
    configureWindow,
    clock,
  } = {},
) {
  const profile = root ?? (await mkdtemp(join(tmpdir(), "t2e-app-")));
  await writeFile(join(profile, "fixture-marker"), "synthetic");
  const binary = buildFixtureBinary("workspace-fixture");
  const source = bundle ?? (await desktopCode());
  const errors = [];
  const atFixedTime =
    clock === undefined
      ? configureWindow
      : (window) => {
          freezeClock(clock * 1000)(window);
          configureWindow?.(window);
        };
  let backend;
  let view;
  const start = async (seed) => {
    backend = host(binary, profile, clock === undefined ? env : { ...env, ...hostClock(clock) });
    for (const [section, value] of Object.entries(seed))
      await backend.invoke("write_profile_section", { section, value });
    const current = backend;
    view = mountDesktop(
      source,
      {
        invoke: (command, args) => {
          const forward = () =>
            current.invoke(command, args).catch((error) => {
              errors.push([command, error.message]);
              throw error;
            });
          return command in commands
            ? Promise.resolve(commands[command](args, forward))
            : forward();
        },
      },
      { events: true, path, visible, storage, configureWindow: atFixedTime },
    );
  };
  const stop = async () => {
    const closing = view;
    view = undefined;
    try {
      closing?.close();
    } finally {
      await backend?.close();
    }
  };
  cleanup(t, async () => {
    try {
      await stop();
    } finally {
      if (!root) await rm(profile, { recursive: true, force: true });
    }
  });
  const seed = { ...sections };
  if (language) seed.onboarding ??= { runner: "claude", language, guideFinished: true, chrome: {} };
  await start(seed);
  return {
    root: profile,
    errors,
    get backend() {
      return backend;
    },
    get view() {
      return view;
    },
    text: () => view.doc.body.textContent,
    async restart() {
      await stop();
      await start({});
      return view;
    },
  };
}
