import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ui as panels } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { dom, organizations, until } from "./conversation-helpers.mjs";
import { buildWorkerBinary, cleanup } from "./fixture-host.mjs";

async function cloudServer(t, { docker } = {}) {
  const root = await mkdtemp(join(tmpdir(), "t2e-compose-"));
  const binary = buildWorkerBinary();
  const data = join(root, "server");
  await mkdir(data, { recursive: true });
  const env = { T2E_WORKER_ROOT: data, ...(docker ? { T2E_WORKER_DOCKER: docker } : {}) };
  const service = spawn(binary, ["serve"], { env, stdio: "ignore" });
  const stopped = new Promise((done) => service.once("close", done));
  cleanup(t, async () => {
    service.kill();
    await stopped;
    await rm(root, { recursive: true, force: true });
  });
  const run = (args, input = "") => {
    const out = spawnSync(binary, args, {
      env: { T2E_WORKER_ROOT: data },
      input,
      encoding: "utf8",
    });
    const reply = JSON.parse(out.stdout);
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  };
  return { root, binary, run };
}

async function type(view, label, value) {
  const control = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")]
        .find((el) => el.firstChild?.textContent.trim() === label)
        ?.querySelector("input, textarea"),
    label,
  );
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value").set.call(control, value);
  control.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
}

test("Compose recipes linked on the cloud server with link-compose are listed only for their organization in the deployment dashboard, and an unregistered name is refused", async (t) => {
  const server = await cloudServer(t);
  const recipes = join(server.root, "recipes");
  await mkdir(recipes);
  for (const name of ["web", "jobs", "billing"])
    await writeFile(
      join(recipes, `${name}.yaml`),
      `services:\n  ${name}:\n    image: example.invalid/${name}\n`,
    );
  server.run(["link-compose", "personal", "web-stack", join(recipes, "web.yaml")]);
  server.run(["link-compose", "personal", "jobs-stack", join(recipes, "jobs.yaml")]);
  server.run(["link-compose", "company", "billing-stack", join(recipes, "billing.yaml")]);
  const app = await openApp(t, {
    root: server.root,
    language: "ko",
    env: { T2E_FIXTURE_WORKER_BIN: server.binary },
    sections: { organizations: { ...organizations, current: "personal" } },
  });
  const view = await app.restart();
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  const settings = await panels(view).openSettingsTab("클라우드 서버");
  await type(view, "클라우드 서버 이름", "Fixture Linux");
  await type(view, "SSH 호스트 별칭", "fixture-worker");
  await view.click("클라우드 서버 연결");
  await view.find(
    () =>
      settings
        .querySelector('[aria-label="연결된 클라우드 서버"] li')
        ?.textContent.includes("Fixture Linux"),
    "connected cloud server",
  );
  const ui = dom(view);
  ui.w.location.hash = "deployments";
  await ui.shows("배포 상황판");
  await ui.click("Compose servers");
  await ui.choose("Server recipe", "jobs-stack");
  const options = () => {
    const trigger = ui
      .all('[role="combobox"]')
      .find((el) => el.getAttribute("aria-label")?.startsWith("Server recipe"));
    return trigger;
  };
  assert.ok(options());
  ui.key(options(), "Enter");
  const listed = await until(() => {
    const rows = ui.all('[role="option"]').map((el) => el.textContent.trim());
    return rows.length ? rows : null;
  }, "recipe options");
  assert.deepEqual([...listed].sort(), ["jobs-stack", "web-stack"]);
  ui.key(options(), "Escape");
  const calls = JSON.parse(
    JSON.stringify(
      app.backend.calls.filter((c) => c.command === "jobs_control").map((c) => c.args.action),
    ),
  );
  assert.deepEqual(
    calls.find((c) => c.request.kind === "locations"),
    {
      kind: "worker",
      request: { kind: "locations", organization: "personal" },
    },
  );
  const listing = calls.find((c) => c.request.kind === "run");
  assert.equal(listing.request.organization, "personal");
  assert.deepEqual(listing.request.input, { kind: "composeRecipes", organization: "personal" });
  await assert.rejects(
    app.backend.invoke("jobs_control", {
      action: {
        kind: "worker",
        request: {
          kind: "run",
          organization: "personal",
          location: listing.request.location,
          input: { kind: "composePreview", organization: "personal", recipe: "billing-stack" },
        },
      },
    }),
    /Register this Compose recipe/,
  );
});

test("Compose preview inspects configuration, cancelling sends no deployment, and confirming runs docker compose up once to completion", async (t) => {
  const dockerRoot = await mkdtemp(join(tmpdir(), "t2e-docker-mock-"));
  cleanup(t, () => rm(dockerRoot, { recursive: true, force: true }));
  const dockerBin = join(dockerRoot, "docker");
  const dockerLog = join(dockerRoot, "calls.jsonl");
  await writeFile(
    dockerBin,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const stdin = args.includes("up") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(dockerLog)}, JSON.stringify({ args, stdin }) + "\\n");
if (args.includes("config")) {
  process.stdout.write(JSON.stringify({ services: { jobs: { image: "example.invalid/jobs" } } }));
}
`,
    { mode: 0o755 },
  );
  const server = await cloudServer(t, { docker: dockerBin });
  const recipes = join(server.root, "recipes");
  await mkdir(recipes);
  const recipeFile = join(recipes, "jobs.yaml");
  await writeFile(recipeFile, "services:\n  jobs:\n    image: example.invalid/jobs\n");
  server.run(["link-compose", "personal", "jobs-stack", recipeFile]);
  const app = await openApp(t, {
    root: server.root,
    language: "ko",
    env: { T2E_FIXTURE_WORKER_BIN: server.binary, T2E_WORKER_DOCKER: dockerBin },
    sections: { organizations: { ...organizations, current: "personal" } },
  });
  const view = await app.restart();
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  const settings = await panels(view).openSettingsTab("클라우드 서버");
  await type(view, "클라우드 서버 이름", "Fixture Linux");
  await type(view, "SSH 호스트 별칭", "fixture-worker");
  await view.click("클라우드 서버 연결");
  await view.find(
    () =>
      settings
        .querySelector('[aria-label="연결된 클라우드 서버"] li')
        ?.textContent.includes("Fixture Linux"),
    "connected cloud server",
  );
  const dockerCalls = async () =>
    (await readFile(dockerLog, "utf8").catch(() => ""))
      .split("\n")
      .slice(0, -1)
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  const ui = dom(view);
  ui.w.location.hash = "deployments";
  await ui.shows("배포 상황판");
  await ui.click("Compose servers");
  await ui.button("Preview Compose deployment");
  await ui.click("Preview Compose deployment");
  await ui.button("Confirm Compose deployment");
  await until(
    () =>
      view.doc.querySelector("fieldset output")?.textContent?.trim() === "preview" &&
      view.doc.querySelector("fieldset p")?.textContent?.trim() === "jobs",
    "preview renders resolved services",
  );
  const afterPreview = await dockerCalls();
  assert.equal(afterPreview.filter((c) => c.args.includes("up")).length, 0);
  assert.ok(afterPreview.some((c) => c.args.includes("config") && c.args.includes("--format")));

  await ui.click("Cancel Compose deployment");
  await until(
    () => !view.doc.body.textContent.includes("Confirm Compose deployment"),
    "cancelled preview clears confirmation buttons",
  );
  assert.equal((await dockerCalls()).filter((c) => c.args.includes("up")).length, 0);

  await ui.click("Preview Compose deployment");
  await ui.button("Confirm Compose deployment");
  await ui.click("Confirm Compose deployment");
  const refresh = await ui.button("Refresh Compose receipt");
  await until(async () => {
    refresh.click();
    const calls = (await dockerCalls()).filter((c) => c.args.includes("up"));
    return calls.length === 1 && view.doc.body.textContent.includes("complete");
  }, "compose deployment runs once and completes");
  const applied = (await dockerCalls()).filter((c) => c.args.includes("up"));
  assert.equal(applied.length, 1);
  assert.deepEqual(JSON.parse(applied[0].stdin), {
    services: { jobs: { image: "example.invalid/jobs" } },
  });
});
