import assert from "node:assert/strict";
import test from "node:test";
import {
  ERROR_BUDGET,
  LEGACY_TSX_LINE_BUDGET,
  MAX_TSX_LINES,
  SHARED_UI_BUDGET,
  THEME_FILE,
  classScope,
  errorBudgetProblems,
  inspectAddonNames,
  inspectClasses,
  inspectColors,
  inspectDesktopUi,
  inspectFileSize,
  inspectIconButtons,
  inspectIconStyles,
  inspectLayout,
  inspectSource,
  inspectTheme,
  sharedUiBudgetProblems,
  signalSendProblems,
  signalSends,
  stylesheetClasses,
  tailwindClasses,
  tallyErrors,
} from "../../scripts/desktop-ui-guards.mjs";

const messages = (file, code) => inspectSource(file, code).map((p) => p.message);
const colors = (file, code) => inspectColors(file, code).map((p) => p.message);

test("components keep try, raw effects, browser storage and raw fields out of render code", () => {
  const broken = `
    import { toast } from "sonner";
    export function Panel() {
      try { localStorage.getItem("x"); } catch {}
      window.addEventListener("focus", () => {});
      setInterval(() => {}, 1000);
      window.dispatchEvent(new Event("x"));
      call("session_git", {});
      return <input/>;
    }`;
  const found = messages("components/panel.tsx", broken);
  for (const pattern of [
    /^sonner/,
    /^try inside Panel/,
    /^localStorage/,
    /window\/document/,
    /timers/,
    /signals/,
    /session_git/,
    /<input>/,
  ])
    assert.ok(
      found.some((m) => pattern.test(m)),
      `missing ${pattern}: ${found.join(" | ")}`,
    );
});

test("the shared homes and safe forms pass", () => {
  const safe = `
    import { useWindowEvent } from "../lib/use-event";
    import { Input } from "./ui/input";
    function helper() { try { return 1; } catch { return 0; } }
    export function Panel({ localStorage }) {
      useWindowEvent("focus", () => {});
      return <Input value={String(helper() + localStorage)}/>;
    }`;
  assert.deepEqual(messages("components/panel.tsx", safe), []);
  assert.deepEqual(messages("lib/stored.ts", "localStorage.getItem('x')"), []);
  assert.deepEqual(messages("lib/session-git.ts", "call('session_git',{})"), []);
  assert.deepEqual(
    messages("../../addons/youtube-player/ui/panel.tsx", "setInterval(()=>{},400)"),
    [],
  );
  assert.deepEqual(messages("components/ui/button.tsx", "export const B=()=> <button/>"), []);
});

test("stylesheets outside the theme file take every color from a theme token", () => {
  const css = `
    .a { color: #fff; }
    .b { background: #aabbccdd; border-color: #abcd; }
    .c { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1); }
    .d { color: hsl(10 20% 30%); fill: oklch(0.5 0.1 20); }
    .e { color: white; border: 1px solid black; }
    .f { --local: red; }
    .g { stroke: lab(50 10 10); background: lch(50 10 10); outline-color: oklab(0.5 0 0); }`;
  const found = colors("panel.css", css);
  for (const literal of [
    "#fff",
    "#aabbccdd",
    "#abcd",
    "rgba(",
    "hsl(",
    "oklch(",
    "white",
    "black",
    "red",
    "lab(",
    "lch(",
    "oklab(",
  ])
    assert.ok(
      found.some((m) => m.includes(`${literal}`)),
      `missing ${literal}: ${found.join(" | ")}`,
    );
  const safe = `
    a:hover, #main, .x:not(:disabled) { color: var(--foreground); }
    .a { background: color-mix(in srgb, var(--primary) 20%, transparent); white-space: nowrap; }
    .b { color: currentColor; border-color: inherit; fill: none; }
    .c { box-shadow: 0 1px 2px var(--shadow-soft); }`;
  assert.deepEqual(colors("panel.css", safe), []);
  assert.deepEqual(colors(THEME_FILE, ":root { --background: #ffffff; }"), []);
});

test("scripts take every color from a theme token, including Tailwind classes", () => {
  const code = `
    const a = "#202025";
    const b = { boxShadow: "0 6px 18px rgba(0,0,0,.12)" };
    ctx.fillStyle = "white";
    const c = { color: "black" };
    export const P = () => <div className="bg-red-500 text-white px-2" />;
    export const Q = () => <div className="hover:bg-[#123456]" />;
    export const R = () => <svg><path fill="#0a0b0c" /></svg>;`;
  const found = colors("components/panel.tsx", code);
  for (const literal of [
    "#202025",
    "rgba(",
    "white",
    "black",
    "bg-red-500",
    "text-white",
    "bg-[#123456]",
    "#0a0b0c",
  ])
    assert.ok(
      found.some((m) => m.includes(literal)),
      `missing ${literal}: ${found.join(" | ")}`,
    );
  const safe = `
    const tone = { id: "pink", label: "pink" };
    const s = { background: "var(--avatar-pink)", color: "transparent" };
    const link = "see #section-two";
    export const P = () => <div className="bg-primary text-muted-foreground border-border bg-[var(--card)] text-[13px]" />;`;
  assert.deepEqual(colors("components/panel.tsx", safe), []);
});

test("every theme block in the theme file sets the same token names and Tailwind maps the shared ones", () => {
  const required = ["--background", "--status-info"];
  const light =
    "--background: #fff; --status-info: #00f; --shadow-soft: 0 1px #000; --canvas: #eee;";
  const dark =
    "--background: #000; --status-info: #00f; --shadow-soft: 0 1px #fff; --canvas: #111;";
  const mapped =
    "@theme inline { --color-background: var(--background); --color-status-info: var(--status-info); }";
  const found = (theme, index = mapped) =>
    inspectTheme(theme, index, required).map((p) => `${p.file}:${p.line} ${p.message}`);
  assert.deepEqual(found(`:root { ${light} }\n.dark { ${dark} }`), []);
  assert.deepEqual(found(`:root { ${light} }`), [
    "theme.css:1 the theme has no .dark block that sets tokens",
  ]);
  assert.deepEqual(found(`.dark { ${dark} }`), [
    "theme.css:1 the theme has no :root block that sets tokens",
  ]);
  assert.deepEqual(
    found(`:root { ${light} }\n.dark { ${dark.replace("--canvas: #111;", "--extra: #111;")} }`),
    [
      "theme.css:2 .dark does not set --canvas, which :root sets",
      "theme.css:2 .dark sets --extra, which :root does not set",
    ],
  );
  assert.deepEqual(
    found(
      `:root { ${light.replace("--status-info", "--pink-soft")} }\n.dark { ${dark.replace("--status-info", "--pink-soft")} }`,
    ),
    [
      "theme.css:1 the theme is missing --status-info",
      "theme.css:1 --pink-soft is named after a color: name a token after what it is used for",
    ],
  );
  assert.deepEqual(
    found(
      `:root { ${light} }\n.dark { ${dark} }`,
      "@theme inline { --color-background: var(--background); }",
    ),
    [
      'index.css:1 Tailwind does not map --status-info: add "--color-status-info: var(--status-info);" to @theme',
    ],
  );
  const missing = inspectTheme(":root { --x: 1; }\n.dark { --x: 1; }", "").map((p) => p.message);
  assert.equal(missing.length, 49, missing.join(" | "));
  for (const name of [
    "--background",
    "--brand-foreground",
    "--sidebar-ring",
    "--status-neutral-fill",
  ])
    assert.ok(missing.includes(`the theme is missing ${name}`), name);
});

test("icon buttons have names, take an icon size and leave glyph and cell sizes to the shared stylesheet", () => {
  const code = `
    import { Plus, X } from "lucide-react";
    import { Button } from "./ui/button";
    export const P = ({ wide }) => (
      <>
        <Button size="icon" aria-label="Add"><Plus /></Button>
        <Button size={wide ? "sm" : "icon-sm"} aria-label="Close"><X /></Button>
        <Button variant="outline">Save</Button>
        <Button variant="outline"><Plus />Add</Button>
        <Button onClick={close}><Spinner /></Button>
        <Button onClick={close}><X /></Button>
        <Button size="icon"><Plus /></Button>
        <Button size="icon-xs" aria-label="Add"><Plus size={12} /></Button>
        <Button size="icon" aria-label="Add" className="h-6 w-6"><Plus /></Button>
        <Button size="icon" style={{ width: 20 }}><Plus strokeWidth={1} /></Button>
      </>
    );`;
  const found = inspectIconButtons("components/panel.tsx", code).map(
    (p) => `${p.line}:${p.message.split(":")[0]}`,
  );
  assert.deepEqual(found, [
    '11:<Button> that holds only <X> needs an icon size such as size="icon"',
    "12:icon button without aria-label",
    "13:icon button sets its own glyph or cell size",
    "14:icon button sets its own glyph or cell size",
    "15:icon button without aria-label",
    "15:icon button sets its own glyph or cell size",
  ]);
  assert.deepEqual(inspectIconButtons("lib/panel.ts", code), []);
});

test("screen stylesheets leave icon button sizes and strokes to the shared stylesheet", () => {
  const css = `
    .panel [data-icon-button] { width: 20px; }
    .topbar-right button { color: var(--foreground); height: 30px; }
    .context-indicator { stroke-width: 2; }
    .energy-trigger { min-width: 2rem; }
    .topbar-right button { gap: 4px; width: var(--icon-cell); }
    .panel .row { width: 20px; }
    .topbar-right { width: 40px; }`;
  const found = inspectIconStyles("components/panel.css", css);
  assert.deepEqual(
    found.map((p) => p.line),
    [2, 3, 4, 5],
  );
  assert.match(
    found[0].message,
    /^\.panel \[data-icon-button\] sets an icon button's size or stroke/u,
  );
  assert.deepEqual(inspectIconStyles("components/ui/icon-buttons.css", css), []);
  assert.deepEqual(inspectIconStyles("components/panel.tsx", css), []);
});

test("a signal sent right after a host command belongs in the command table and an allowed send must still exist", () => {
  const code = [
    "async function save() {",
    '  await call("save_vault_account", { input });',
    "  setSaved(true);",
    '  signals.warning.send({ message: "Check the queue" });',
    "  signals.vaultChange.send();",
    "}",
    'const open = () => signals.navigate.send("today");',
    ...Array.from({ length: 12 }, () => ""),
    "const refresh = () => signals.workspaceChange.send();",
  ].join("\n");
  const sends = signalSends("x.tsx", code);
  assert.deepEqual(sends, [
    { file: "x.tsx", topic: "vaultChange", line: 5, afterHost: true },
    { file: "x.tsx", topic: "workspaceChange", line: 20, afterHost: false },
  ]);
  const found = (allowed) =>
    signalSendProblems(sends, allowed).map((p) => `${p.file}:${p.line} ${p.message}`);
  assert.deepEqual(found({}), [
    "x.tsx:5 signals.vaultChange.send right after a host command: list the command in lib/command-signals.ts so it publishes once it succeeds",
  ]);
  assert.deepEqual(found({ "x.tsx vaultChange": "the vault told the screen itself" }), []);
  assert.deepEqual(found({ "x.tsx vaultChange": "kept", "gone.ts guideChange": "kept" }), [
    "gone.ts:0 gone.ts guideChange is allowed as a send that follows no command, but the send is gone: remove it from SENDS_NOT_AFTER_COMMAND",
  ]);
});

test("moved parts use only class names a stylesheet rule or Tailwind defines", async () => {
  const styled = stylesheetClasses(`
    .billing-card > h3, .row:hover { color: var(--foreground); content: ".not-a-class"; }
    @media (max-width: 700px) { .billing-row { gap: 4px; } }`);
  assert.deepEqual([...styled].sort(), ["billing-card", "billing-row", "row"]);
  const utilities = await tailwindClasses();
  const code = `
    import { cn } from "cn";
    const v = cva("inline-flex", { variants: { size: { "lost-key": "lost-variant h-8" } } });
    export const P = ({ on, tone }) => (
      <section className="billing-card gap-3 lost-card">
        <div className={cn("bg-card text-muted-foreground", on && "lost-cond", { "lost-key": on })} />
        <p className={\`billing-row status-\${tone} lost-template\`} />
        <i className={on ? "group hover:bg-primary/50" : "grid-cols-[1fr_auto] lost-branch"} />
      </section>
    );`;
  const found = inspectClasses("features/usage/Billing.tsx", code, styled, utilities).map(
    (p) => `${p.line}:${p.message.split(" ")[1]}`,
  );
  assert.deepEqual(found.sort(), [
    "3:lost-variant",
    "5:lost-card",
    "6:lost-cond",
    "6:lost-key",
    "7:lost-template",
    "8:lost-branch",
  ]);
  assert.deepEqual(
    inspectClasses(
      "features/usage/Billing.tsx",
      '<p className="billing-row size-4" />',
      styled,
      utilities,
    ),
    [],
  );
  assert.ok(classScope("features/usage/Billing.tsx"));
  assert.ok(!classScope("features/usage/model.ts"));
});

test("moved parts lay out forms, lists and labelled fields with classes", () => {
  const code = `
    export const P = (props) => (
      <form>
        <Label>Name<Input /></Label>
        <ul className="grid gap-2"><li>a</li></ul>
        <ol {...props} />
        <Label className="grid gap-1.5">Unit<Input /></Label>
      </form>
    );`;
  const found = inspectLayout("features/usage/Panel.tsx", code).map(
    (p) => `${p.line}:${p.message.split(" ")[0]}`,
  );
  assert.deepEqual(found, ["3:<form>", "4:<Label>"]);
});

test("a toast raised while handling a failure is an error toast", () => {
  const broken = `
    import { notify } from "@/components/ui/toast";
    import { attempt } from "@/lib/attempt";
    async function save() {
      try { await run(); } catch (err) { notify("저장하지 못했어요"); }
      run().catch(() => notify("실패", { id: "x" }));
      run().then(() => {}, () => notify("실패"));
      await attempt(run, () => { notify("실패", { kind: "done" }); });
    }`;
  const found = messages("components/panel.tsx", broken).filter((m) => /error toast/.test(m));
  assert.equal(found.length, 4, found.join(" | "));
  const safe = `
    import { notify, notifyFailure } from "./ui/toast";
    async function save() {
      try { await run(); notify("저장했어요."); } catch (err) { notify("실패", { kind: "error", id: "save" }); }
      run().then(() => notify("저장했어요.")).catch((err) => notifyFailure("save", err));
    }
    export function Form() {
      const [notice, notify] = useState("");
      run().catch(() => notify("실패"));
    }`;
  assert.deepEqual(
    messages("components/panel.tsx", safe).filter((m) => /error toast/.test(m)),
    [],
  );
});

test("raw error renderings and silent swallows are counted where they are written", () => {
  const code = `
    import { attempt } from "@/lib/attempt";
    async function load() {
      run().catch((e) => setError(String(e)));
      run().catch((err) => setError(err.message));
      run().catch((error) => setError((error as Error).message));
      run().catch((reason) => setError(\`실패: \${reason}\`));
      try { await run(); } catch (cause) { show(cause.toString()); }
      run().catch(() => {});
      run().catch(() => undefined);
      run().catch(() => null);
      run().then(ok, () => {});
      await attempt(run, () => {});
      try { await run(); } catch {}
    }`;
  const tally = tallyErrors("components/panel.tsx", code);
  assert.equal(tally.raw.length, 5, JSON.stringify(tally.raw));
  assert.equal(tally.silent.length, 6, JSON.stringify(tally.silent));
  const safe = `
    import { errorText, ignoreOptional, optionalRead } from "@/lib/error-text";
    async function load() {
      run().catch((e) => setError(errorText(e, "목록을 불러오지 못했어요.")));
      ignoreOptional(save());
      const saved = await optionalRead(read(), null);
      try { await run(); } catch (e) { notifyFailure("load", e); }
      const text = String(count);
      const label = item.message;
    }`;
  assert.deepEqual(tallyErrors("components/panel.tsx", safe), { raw: [], silent: [] });
  assert.deepEqual(tallyErrors("lib/error-text.ts", code), { raw: [], silent: [] });
});

test("raw error renderings and silent swallows only go down from their stored budget", () => {
  const at = (n) => Array.from({ length: n }, (_, i) => ({ file: "x.tsx", line: i + 1 }));
  assert.deepEqual(
    errorBudgetProblems({ raw: at(ERROR_BUDGET.raw), silent: at(ERROR_BUDGET.silent) }),
    [],
  );
  const over = errorBudgetProblems({
    raw: at(ERROR_BUDGET.raw + 1),
    silent: at(ERROR_BUDGET.silent + 1),
  }).map((p) => p.message);
  assert.equal(over.length, 2, over.join(" | "));
  assert.match(over[0], /raw error/);
  assert.match(over[1], /silent/);
});

test("core screen code may not name an add-on, while the add-on's own files may", () => {
  const named = inspectAddonNames(
    "components/workbench.tsx",
    'const a = 1;\nopen("youtube");\nconst label = "YouTube";',
  );
  assert.deepEqual(
    named.map((p) => p.line),
    [2, 3],
  );
  assert.match(named[0].message, /belongs to an add-on/);
  assert.deepEqual(inspectAddonNames("workbench.css", ".youtube-panel{display:flex}").length, 1);
  assert.deepEqual(
    inspectAddonNames("../../addons/youtube-player/ui/panel.tsx", 'open("youtube")'),
    [],
  );
  assert.deepEqual(inspectAddonNames("components/workbench.tsx", "open(addonPanel)"), []);
});

test("new .tsx files stay within 400 lines and legacy files only shrink below their budget", () => {
  const repeatedLines = (count) =>
    Array.from({ length: count }, (_, i) => `const x${i} = ${i};`).join("\n");
  assert.deepEqual(inspectFileSize("lib/model.ts", repeatedLines(MAX_TSX_LINES + 50)), []);
  assert.deepEqual(inspectFileSize("components/fresh-panel.tsx", repeatedLines(MAX_TSX_LINES)), []);
  const newOver = inspectFileSize("components/fresh-panel.tsx", repeatedLines(MAX_TSX_LINES + 1));
  assert.equal(newOver.length, 1);
  assert.equal(newOver[0].line, MAX_TSX_LINES + 1);
  assert.match(newOver[0].message, /limit 400/);
  assert.match(newOver[0].message, /policy\.ts/);
  const legacyEntries = Object.entries(LEGACY_TSX_LINE_BUDGET);
  assert.ok(legacyEntries.length > 0);
  const [legacyFile, legacyBudget] = legacyEntries[0];
  assert.ok(legacyBudget > MAX_TSX_LINES);
  assert.deepEqual(inspectFileSize(legacyFile, repeatedLines(legacyBudget)), []);
  const legacyOver = inspectFileSize(legacyFile, repeatedLines(legacyBudget + 1));
  assert.equal(legacyOver.length, 1);
  assert.equal(legacyOver[0].line, legacyBudget + 1);
  assert.match(legacyOver[0].message, new RegExp(`limit ${legacyBudget}`));
});

test("the desktop UI has no guard problems", async () => {
  assert.deepEqual(await inspectDesktopUi(), []);
});

test("direct alerts, locale calls and clipboard use share limits across core and add-on screens", () => {
  const totals = { alert: 0, locale: 0, clipboard: 0 };
  inspectSource(
    "components/example.tsx",
    `const text = 'role="alert"';
   const warning = <span role={"alert"}/>;
   const day = when.toLocaleDateString();
   const count = size?.toLocaleString();
   navigator.clipboard.writeText(text);`,
    totals,
  );
  inspectSource(
    "../../addons/example/ui/view.tsx",
    `const warning = <div role="alert"/>;
   navigator["clipboard"]?.writeText(when.toLocaleTimeString());`,
    totals,
  );
  assert.deepEqual(totals, { alert: 2, locale: 3, clipboard: 2 });
  assert.deepEqual(sharedUiBudgetProblems(SHARED_UI_BUDGET), []);
  for (const [name, limit] of Object.entries(SHARED_UI_BUDGET)) {
    const over = sharedUiBudgetProblems({ ...SHARED_UI_BUDGET, [name]: limit + 1 });
    assert.equal(over.length, 1);
    assert.ok(over[0].message.includes(name));
  }
});
