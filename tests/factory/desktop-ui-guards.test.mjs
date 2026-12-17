import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  inspectLayout,
  inspectSource,
  sharedUiBudgetProblems,
  stylesheetClasses,
  tailwindClasses,
  tallyErrors,
  themeBlocks,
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

test("every theme block in the theme file sets the same token names and Tailwind maps the shared ones", async () => {
  const theme = await readFile(`desktop-ui/src/${THEME_FILE}`, "utf8");
  const blocks = themeBlocks(theme);
  assert.ok(blocks.has(":root") && blocks.has(".dark"), [...blocks.keys()].join(", "));
  const names = [...blocks.get(":root")].sort();
  for (const [selector, tokens] of blocks) assert.deepEqual([...tokens].sort(), names, selector);
  for (const name of [
    "background",
    "foreground",
    "card",
    "card-foreground",
    "popover",
    "popover-foreground",
    "primary",
    "primary-foreground",
    "secondary",
    "secondary-foreground",
    "muted",
    "muted-foreground",
    "accent",
    "accent-foreground",
    "destructive",
    "destructive-foreground",
    "border",
    "input",
    "ring",
    "chart-1",
    "chart-2",
    "chart-3",
    "chart-4",
    "chart-5",
    "sidebar",
    "sidebar-foreground",
    "sidebar-primary",
    "sidebar-primary-foreground",
    "sidebar-accent",
    "sidebar-accent-foreground",
    "sidebar-border",
    "sidebar-ring",
    "brand",
    "brand-foreground",
  ])
    assert.ok(names.includes(`--${name}`), `missing --${name}`);
  for (const tone of ["success", "warning", "info", "error", "neutral"])
    for (const suffix of ["", "-surface", "-fill"])
      assert.ok(names.includes(`--status-${tone}${suffix}`), `missing --status-${tone}${suffix}`);
  for (const name of names)
    assert.doesNotMatch(name, /^--(green|mint|pink|red|blue|white|black)(-|$)/u, name);
  const index = await readFile("desktop-ui/src/index.css", "utf8");
  for (const name of names.filter((n) => !n.startsWith("--shadow-")))
    if (
      /^--(?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring|chart-\d|sidebar|brand|status-)/u.test(
        name,
      )
    )
      assert.match(index, new RegExp(`--color-${name.slice(2)}: var\\(${name}\\);`, "u"), name);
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

async function declarations(file, selector) {
  const css = await readFile(new URL(`../../desktop-ui/src/${file}`, import.meta.url), "utf8");
  const rule = [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)].find(
    ([, head]) => head.trim() === selector,
  );
  assert.ok(rule, selector);
  return Object.fromEntries(
    rule[2]
      .split(";")
      .map((line) => line.split(":").map((part) => part.trim()))
      .filter(([name, value]) => name && value),
  );
}

test("notice tooltips and action menus are drawn on the popover surface and highlight items with the accent tokens", async () => {
  for (const selector of [".notice-brand-tooltip", ".notice-action-menu"]) {
    const rule = await declarations("components/notice-service.css", selector);
    assert.equal(rule.background, "var(--popover)", selector);
    assert.equal(rule.color, "var(--popover-foreground)", selector);
  }
  const item = await declarations(
    "components/notice-service.css",
    ".notice-action-menu [data-highlighted]",
  );
  assert.equal(item.background, "var(--accent)");
  assert.equal(item.color, "var(--accent-foreground)");
});

test("the cloud release stage box sits on the muted surface token rather than a text color", async () => {
  const rule = await declarations("components/cloud-releases.css", ".release-stage");
  assert.equal(rule.background, "var(--muted)");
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
