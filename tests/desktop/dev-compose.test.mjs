import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ui as panels } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { dom, organizations, until } from "./conversation-helpers.mjs";
import { buildWorkerBinary, cleanup } from "./fixture-host.mjs";

async function cloudServer(t) {
  const root = await mkdtemp(join(tmpdir(), "t2e-compose-"));
  const binary = buildWorkerBinary();
  const data = join(root, "server");
  await mkdir(data, { recursive: true });
  const service = spawn(binary, ["serve"], { env: { T2E_WORKER_ROOT: data }, stdio: "ignore" });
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
