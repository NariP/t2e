import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";

test("reviewed generation sends selected references once and restores all three media kinds into the same conversation after restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "creative-generate-"));
  let backend;
  let ui;
  t.after(async () => {
    try {
      ui?.close();
    } finally {
      await backend?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const root = join(dir, "profile");
  await mkdir(root);
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const binary = buildFixtureBinary("maintenance-fixture");
  backend = host(binary, root);
  const invoke = (command, args) => backend.invoke(command, args);
  const req = (op, data) => invoke("creative_action", { request: { op, ...data } });
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));
  const install = (bundle, context) =>
    invoke("artifact_library", {
      request: {
        op: "install",
        origin: `local:test/${bundle.manifest.packageId}`,
        bundle,
        context,
      },
    });
  await install(
    {
      manifest: await json("addons/creative-studio/artifact.json"),
      files: {
        "panels/materials.json": await json("addons/creative-studio/panels/materials.json"),
      },
    },
    null,
  );
  const personal = { organization: "personal" };
  const sources = {};
  const orgs = {
    current: "personal",
    organizations: [{ id: "personal", color: "#334455", name: "Personal" }],
    accounts: [],
    defaults: [],
    connectorBindings: [],
  };
  for (const kind of ["seedance-video", "minimax-creative", "mureka-music", "byteplus-video"]) {
    const manifest = await json(`integrations/${kind}/artifact.json`);
    const source = await install({ manifest, files: {} }, personal);
    sources[kind] = source;
    orgs.accounts.push({
      id: kind,
      label: `Test ${manifest.name}`,
      service: kind,
      kind: "api-key",
      owner: "personal",
      scope: ["personal"],
    });
    orgs.connectorBindings.push({
      connectorId: source.id,
      organization: "personal",
      origin: manifest.baseUrl,
      service: kind,
      keyId: kind,
    });
  }
  await invoke("write_profile_section", { section: "organizations", value: orgs });
  const bot = await invoke("workspace_mutate", {
    request: { kind: "newBot", name: "Media bot", org: "personal" },
  });
  const { id: thread } = await invoke("workspace_mutate", {
    request: { kind: "newThread", space: bot.id, title: "Production requests" },
  });
  const ref = await readFile("tests/creative/fixtures/slide.png");
  const upload = await invoke("media_begin", { thread, name: "Storyboard.png" });
  await invoke("media_append", { id: upload, offset: 0, bytes: [...ref] });
  await invoke("media_finish", { id: upload, size: ref.length });
  const project = join(dir, "Posters");
  await mkdir(project);
  await writeFile(join(project, "Project poster.png"), ref);
  await invoke("workspace_mutate", {
    request: { kind: "connectProject", path: project, org: "personal" },
  });
  const code = await buildDesktop();
  ui = mountDesktop(code, { invoke });
  await ui.click("Creative studio");
  await ui.field("Generation service", sources["seedance-video"].id);
  await ui.field("Generation prompt", "Animate this storyboard");
  const label = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("label")].find((v) =>
        v.textContent.includes("Reference · Storyboard.png"),
      ),
    "reference picker",
  );
  label.control.click();
  await ui.click("Review generation");
  await ui.find(
    () =>
      ui.doc
        .querySelector('[aria-label="Generation review"]')
        ?.textContent.includes("Upload reference · Storyboard.png"),
    "exact file to upload",
  );
  const now = Math.ceil(Date.now() / 1000);
  const tick = (time) => invoke("creative_fixture_tick", { now: time });
  const deliveries = async () => {
    try {
      return (await readFile(join(root, "generation-requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  };
  await tick(now);
  assert.deepEqual(await deliveries(), []);
  await ui.click("Approve generation");
  await ui.find(() => ui.doc.body.textContent.includes("queued"), "queued status");
  await ui.click("Close panel");
  await tick(now + 1);
  assert.equal((await deliveries()).length, 1);
  ui.close();
  ui = undefined;
  await backend.close();
  backend = host(binary, root);
  ui = mountDesktop(code, { invoke });
  await tick(now + 12);
  await tick(now + 13);
  await ui.click("Creative studio");
  const completed = await req("history", personal);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].state, "done");
  const initial = await invoke("creative_index", { ...personal, search: "", offset: 0 });
  await ui.button(initial.items.find((v) => v.category === "generated").name);
  assert.equal((await deliveries()).filter((v) => v.method === "POST").length, 1);
  await ui.click("Close panel");
  for (const [name, kind, model] of [
    ["minimax-creative", "image", "image-01"],
    ["minimax-creative", "video", "MiniMax-H3"],
    ["mureka-music", "audio", "auto"],
    ["byteplus-video", "video", "fixture-endpoint"],
  ]) {
    const s = sources[name];
    const { id } = await req("review", {
      input: {
        ...personal,
        thread,
        connector: s.id,
        revision: s.revision,
        kind,
        model,
        account: name,
        prompt: `Generate ${model}`,
        references: [],
        duration: 6,
        resolution: name === "minimax-creative" ? "768P" : "720p",
        ratio: "1:1",
        schedule: now + 500,
      },
    });
    await req("confirm", { ...personal, id });
  }
  for (const time of [now + 20, now + 30, now + 499, now + 500, now + 510, now + 520])
    await tick(time);
  const calls = await deliveries();
  assert.equal(calls.filter((r) => r.method === "POST").length, 5);
  assert.equal(calls.filter((r) => r.method === "GET").length, 4);
  assert.equal(
    calls[0].body.content[1].image_url.url,
    `data:image/png;base64,${ref.toString("base64")}`,
  );
  assert.equal(calls[0].account, "seedance-video");
  const history = await req("history", personal);
  assert.equal(history.length, 5);
  assert.ok(history.every((j) => j.state === "done"));
  const data = await invoke("creative_index", { ...personal, search: "", offset: 0 });
  assert.equal(data.items.filter((i) => i.category === "generated").length, 5);
  assert.ok(data.items.some((i) => i.category === "attachment"));
  assert.ok(data.items.some((i) => i.category === "project"));
  const audio = data.items.find((i) => i.name.endsWith("wav"));
  const downloaded = await invoke("media_chunk", { thread, digest: audio.digest, index: 0 });
  assert.deepEqual(Buffer.from(downloaded), await readFile("tests/creative/fixtures/audio.wav"));
  await ui.click("Creative studio");
  await ui.button(audio.name);
  await ui.click("Close panel");
  await ui.click("Workspace");
  await ui.click("Media bot");
  await ui.click("Production requests");
  await ui.find(
    () => ui.doc.body.textContent.includes(`auto · ${audio.name}`),
    "local chat completion",
  );
});
