import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { buildExtension } from "../../integrations/chrome-extension/build.mjs";
import { CHROME, skip } from "../browser-engine/fixture.mjs";
import { waitFor } from "../desktop/dom-fixture.mjs";

const PAGE = `<!doctype html><title>Fixture form</title><main>
<h1>Orders</h1><label>Name <input id="name"></label><input id="file" type="file" aria-label="Photo">
<button id="save" onclick="window.saves=(window.saves||0)+1;document.querySelector('#result').textContent='Saved '+document.querySelector('#name').value+' #'+window.saves">Save</button>
<p id="result">Nothing saved</p><p id="picked"></p></main>
<script>document.querySelector('#file').onchange=e=>{document.querySelector('#picked').textContent=e.target.files[0].name}</script>`;

function client(program, args, env) {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], env });
  const waiting = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  return {
    child,
    send(body) {
      const id = `r${++next}`;
      return new Promise((done) => {
        waiting.set(id, done);
        child.stdin.write(`${JSON.stringify({ ...body, id })}\n`);
      });
    },
  };
}

function hostBinary() {
  const prepared =
    process.env.T2E_TEST_BINARIES && JSON.parse(process.env.T2E_TEST_BINARIES)["control-host"];
  if (prepared) return prepared;
  const env = {
    ...process.env,
    PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter),
  };
  const args = [
    "build",
    "--locked",
    "--offline",
    "--example",
    "control-host",
    "--message-format",
    "json",
  ];
  const run = spawnSync(
    "cargo",
    [...args, "--manifest-path", "integrations/chrome-host/Cargo.toml"],
    { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (run.status !== 0) throw Error(run.stderr);
  return run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((row) => row.target?.name === "control-host" && row.executable).executable;
}

let world;
async function start() {
  const root = await mkdtemp(join(tmpdir(), "t2e-control-"));
  const { directory, identity } = await buildExtension(join(root, "build"));
  const native = join(root, "t2e-host");
  await copyFile(hostBinary(), native);
  await chmod(native, 0o700);
  const profile = join(root, "profile");
  const registry = join(profile, "NativeMessagingHosts");
  await mkdir(registry, { recursive: true });
  await writeFile(
    join(registry, `${identity.host}.json`),
    JSON.stringify({
      name: identity.host,
      type: "stdio",
      description: "Isolated acceptance host",
      path: native,
      allowed_origins: [`chrome-extension://${identity.extensionId}/`],
    }),
  );
  const server = createServer((_, response) =>
    response.writeHead(200, { "content-type": "text/html" }).end(PAGE),
  );
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const site = `http://127.0.0.1:${server.address().port}`;
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, LANG: "en_US.UTF-8" };
  const host = client(native, ["--serve"], env);
  const engine = client(process.execPath, [resolve(".out/browser-engine/engine.mjs")], env);
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    executablePath: CHROME,
    env,
    args: [
      `--load-extension=${directory}`,
      `--disable-extensions-except=${directory}`,
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 15000 }));
  const user = context.pages()[0];
  await user.goto(`${site}/mine`);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${identity.extensionId}/popup.html`);
  const { value: code } = await host.send({ op: "issue", org: "mint" });
  await popup.locator('input[name="code"]').fill(code);
  await popup.locator("#pair button").click();
  const statusText = await popup.evaluate(() => ({
    connected: chrome.i18n.getMessage("connected"),
    paused: chrome.i18n.getMessage("paused"),
  }));
  assert.ok(statusText.connected && statusText.paused);
  await popup.locator("#status", { hasText: statusText.connected }).waitFor();
  await user.bringToFront();
  const call = async (sid, args, extra = {}) => {
    const reached = await host.send({ op: "endpoint", org: "mint", sid, title: `Talk ${sid}` });
    if (reached.error) throw Error(reached.error);
    const reply = await engine.send({
      endpoint: reached.value,
      browserContextId: "default",
      extensionTransport: true,
      observationProtocol: 2,
      sid,
      org: "mint",
      readonly: false,
      publicationRoot: join(root, "publications"),
      browserSkillsRoot: join(root, "procedures"),
      workTabsRoot: join(root, "tabs"),
      skillContextId: "Work",
      args,
      ...extra,
    });
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  };
  return {
    root,
    native,
    site,
    server,
    host,
    engine,
    context,
    worker,
    user,
    popup,
    call,
    statusText,
  };
}

before(async () => {
  if (!skip) world = await start();
});
after(async () => {
  if (!world) return;
  await world.context.close();
  for (const { child } of [world.host, world.engine]) child.kill();
  await new Promise((done) => world.server.close(done));
  await rm(world.root, { recursive: true, force: true });
});

const control = (page, name) =>
  page.page.controls.find((item) => item.label?.includes(name) || item.name?.includes(name));
const pageAt = (path) => world.context.pages().find((page) => page.url() === world.site + path);
const until = (check, what) => waitFor(check, what, { timeout: 10000, interval: 50 });

test(
  "F07-07 a conversation opens, reads, fills and verifies a background tab",
  { skip, timeout: 90000 },
  async () => {
    const opened = await world.call("a", { action: "open", url: `${world.site}/work` });
    assert.ok(opened.revision, JSON.stringify(opened));
    const [active] = await world.worker.evaluate(() =>
      chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    );
    assert.equal(active.url, `${world.site}/mine`, "the user's tab stays in front");
    const groups = await world.worker.evaluate(() => chrome.tabGroups.query({}));
    assert.deepEqual(
      groups.map((group) => group.title),
      ["Talk a"],
    );
    const name = control(opened, "Name");
    const save = control(opened, "Save");
    assert.ok(name && save, JSON.stringify(opened.page.controls));
    const done = await world.call("a", {
      action: "execute",
      revision: opened.revision,
      steps: [
        { op: "fill", selector: name.selector, text: "Kim" },
        { op: "click", selector: save.selector },
        { op: "assert", selector: "#result", text: "Saved Kim #1" },
      ],
    });
    assert.equal(done.results.length, 3);
    const read = await world.call("a", {
      action: "read",
      steps: [{ op: "text", selector: "#result" }],
    });
    assert.equal(read.results[0].text, "Saved Kim #1");
    const stale = await world.call("a", {
      action: "execute",
      revision: opened.revision,
      steps: [{ op: "click", selector: save.selector }],
    });
    assert.equal(stale.notExecuted, true);
    assert.equal(await pageAt("/work").evaluate("window.saves"), 1);
  },
);

test(
  "F07-07 a screenshot, an upload and a bounded script work through the extension",
  { skip, timeout: 90000 },
  async () => {
    const shot = await world.call("a", { action: "screen" });
    assert.equal(Buffer.from(shot.image.data, "base64").subarray(1, 4).toString(), "PNG");
    const photo = join(world.root, "photo.png");
    await writeFile(photo, Buffer.alloc(2 * 1024 * 1024, 1));
    const page = await world.call("a", { action: "snapshot" });
    const input = page.page.controls.find((item) => item.type === "file");
    await world.call(
      "a",
      { action: "upload", inputId: input.selector, revision: page.revision },
      { uploadFiles: [photo] },
    );
    assert.equal(await pageAt("/work").locator("#picked").textContent(), "photo.png");
    const full = await world.call("a", { action: "snapshot", detail: "full" });
    const run = await world.call("a", {
      action: "evaluate",
      revision: full.revision,
      script: "return document.title",
    });
    assert.equal(run.results, "Fixture form");
  },
);

test(
  "F07-07 another conversation cannot see or use a leased tab, and the user's tab is never closed",
  { skip, timeout: 90000 },
  async () => {
    const mine = await world.call("a", { action: "tabs" });
    const leased = mine.tabs.find((tab) => tab.url.endsWith("/work")).targetId;
    const theirs = await world.call("b", { action: "tabs" });
    assert.deepEqual(
      theirs.tabs.map((tab) => new URL(tab.url).pathname),
      ["/mine"],
    );
    for (const args of [
      { action: "snapshot", tabId: leased },
      { action: "inspect", tabId: leased, selector: "#result" },
      { action: "reload", tabId: leased },
    ])
      await assert.rejects(
        world.call("b", args).then((value) => {
          if (value.tabClosed) throw Error("not visible");
        }),
      );
    const borrowed = theirs.tabs[0].targetId;
    const page = await world.call("b", { action: "snapshot", tabId: borrowed });
    assert.equal(page.page.title, "Fixture form");
    const kept = await world.call("b", {
      action: "finish_tab",
      tabId: borrowed,
      revision: page.revision,
    });
    assert.equal(kept.keptUserTab, true);
    const { value } = await world.host.send({
      op: "closeGroup",
      org: "mint",
      sid: "b",
      title: "b",
    });
    assert.deepEqual(value.closed, []);
    assert.ok(pageAt("/mine"));
  },
);

test(
  "F07-06 pausing stops a running batch at once and blocks control until resumed",
  { skip, timeout: 90000 },
  async () => {
    const page = await world.call("a", { action: "snapshot" });
    const save = control(page, "Save");
    const running = world.call("a", {
      action: "execute",
      revision: page.revision,
      steps: [
        { op: "click", selector: save.selector },
        { op: "wait", selector: "#never", timeoutMs: 15000 },
        { op: "click", selector: save.selector },
      ],
    });
    const refused = assert.rejects(running);
    await until(
      async () => (await pageAt("/work").evaluate("window.saves")) === 2,
      "the first click",
    );
    await world.popup.locator("#pause").click();
    await world.popup.locator("#status", { hasText: world.statusText.paused }).waitFor();
    await refused;
    const attached = await world.worker.evaluate(async () =>
      (await chrome.debugger.getTargets()).filter((t) => t.extensionId === chrome.runtime.id),
    );
    assert.deepEqual(attached, []);
    await assert.rejects(world.call("a", { action: "snapshot" }), /paused/i);
    assert.equal(await pageAt("/work").evaluate("window.saves"), 2);
    await world.popup.locator("#resume").click();
    await world.popup.locator("#status", { hasText: world.statusText.connected }).waitFor();
    const again = await world.call("a", { action: "snapshot" });
    assert.ok(again.revision);
    assert.equal(await pageAt("/work").evaluate("window.saves"), 2);
  },
);

test(
  "F07-03 login code enters only the paired tab and stays out of reads",
  { skip, timeout: 60000 },
  async () => {
    const tab = await world.context.newPage();
    const url = "https://fixture.test/login";
    try {
      await tab.route(url, (r) =>
        r.fulfill({
          contentType: "text/html",
          body: '<input autocomplete="one-time-code"><h1>Ready</h1>',
        }),
      );
      await tab.goto(url);
      const { tabs } = await world.call("login", { action: "tabs" });
      const tabId = tabs.find((t) => t.url === url)?.targetId;
      assert.ok(tabId);
      await world.call("login", { action: "snapshot", tabId });
      const target = { tabId, ticket: "fixture-paired", selector: "input" };
      const ready = await world.call("login", { ...target, action: "code_prepare" });
      assert.equal(ready.address, "https://fixture.test");
      const result = await world.call("login", {
        ...target,
        action: "code_fill",
        values: ["7Q4X19"],
      });
      assert.equal(result.status, "filled");
      assert.equal(await tab.locator("input").inputValue(), "7Q4X19");
      await tab.locator("input").evaluate((e) => {
        document.querySelector("h1").textContent = `Check ${e.value}`;
      });
      const masked = await world.call("login", { action: "snapshot", tabId });
      assert.ok(masked.revision);
      const heading = await world.call("login", {
        action: "read",
        tabId,
        steps: [{ op: "text", selector: "h1" }],
      });
      assert.equal(heading.results[0].text, "Check [REDACTED]");
      assert.doesNotMatch(JSON.stringify([result, masked, heading]), /7Q4X19/);
    } finally {
      await tab.close();
    }
  },
);

test(
  "F07-07 a lost connection reports an unknown change and never sends it again",
  { skip, timeout: 120000 },
  async () => {
    const page = await world.call("a", { action: "snapshot" });
    const save = control(page, "Save");
    const running = world.call("a", {
      action: "execute",
      revision: page.revision,
      steps: [
        { op: "click", selector: save.selector },
        { op: "wait", selector: "#never", timeoutMs: 15000 },
      ],
    });
    const refused = assert.rejects(running);
    await until(async () => (await pageAt("/work").evaluate("window.saves")) === 3, "the click");
    execFileSync("/usr/bin/pkill", ["-f", `${world.native} chrome-extension`]);
    await refused;
    await world.popup.evaluate(async () => {
      await chrome.storage.local.set({ paused: true });
      await chrome.storage.local.set({ paused: false });
    });
    const back = await world.call("a", {
      action: "read",
      steps: [{ op: "text", selector: "#result" }],
    });
    assert.match(back.results[0].text, /#3$/);
    assert.equal(await pageAt("/work").evaluate("window.saves"), 3);
  },
);

test(
  "F07-07 closing the group closes only this conversation's tabs, and a revoked profile cannot be used",
  { skip, timeout: 90000 },
  async () => {
    const { value } = await world.host.send({
      op: "closeGroup",
      org: "mint",
      sid: "a",
      title: "a",
    });
    assert.equal(value.closed.length, 1);
    await until(() => !pageAt("/work"), "the work tab to close");
    assert.ok(pageAt("/mine"));
    await world.host.send({ op: "revoke", org: "mint" });
    await assert.rejects(world.call("a", { action: "tabs" }), /Pair a Chrome profile/);
    await assert.rejects(
      world.host.send({ op: "endpoint", org: "rose", sid: "a", title: "a" }).then((reply) => {
        throw Error(reply.error);
      }),
      /Pair a Chrome profile/,
    );
    assert.ok((await readFile(join(world.root, "chrome/pairings.json"), "utf8")).length);
  },
);
