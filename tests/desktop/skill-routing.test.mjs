import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("AC-50 project and bot use the local report skill by default; explicit eligible targets get one delivery each", async (t) => {
  const h = await makeWorkspaceHost(t);
  const act = (request) => h.invoke("workspace_mutate", { request });
  const artifact = (request) => h.invoke("artifact_library", { request });
  const db = {
    current: "work",
    organizations: ["work", "personal"].map((id) => ({
      id,
      name: id === "work" ? "Globex" : "Personal",
      color: "#456789",
    })),
    accounts: [],
    defaults: [],
    connectorBindings: [],
  };
  await h.invoke("write_profile_section", { section: "organizations", value: db });
  const projects = {};
  const jobs = {};
  const skills = {};
  for (const org of ["work", "personal"]) {
    const path = join(h.root, `${org} project`);
    await mkdir(join(path, ".agents/skills/report"), { recursive: true });
    await writeFile(
      join(path, ".agents/skills/report/SKILL.md"),
      `---\nname: report\ndescription: Company report\n---\n${org} reporting instructions\n`,
    );
    projects[org] = (await act({ kind: "connectProject", org, path })).id;
  }
  const bot = (await act({ kind: "newBot", org: "work", name: "Report bot" })).id;
  const actors = [projects.work, bot];
  for (const actor of actors) {
    await act({ kind: "newThread", space: actor, title: `Report for ${actor}` });
  }
  for (const org of ["work", "personal"]) {
    const ctx = { organization: org };
    const add = (m) =>
      artifact({
        op: "create",
        requestId: crypto.randomUUID(),
        context: ctx,
        bundle: {
          manifest: { schemaVersion: 1, version: "1.0.0", packageId: crypto.randomUUID(), ...m },
          files: {},
        },
      });
    let c = await add({
      name: `${org} Mail`,
      kind: "connector",
      baseUrl: "https://mail.example.invalid",
      requiresAuth: true,
      actions: [{ id: "send", title: "Send report", path: "/reports", operation: "create" }],
    });
    if (org === "personal")
      c = await artifact({
        op: "share",
        id: c.id,
        revision: c.revision,
        context: ctx,
        grants: [{ organization: "work" }],
      });
    let f = await add({
      name: `${org} Delivery`,
      kind: "workflow",
      steps: ["Send report"],
      calls: [{ connector: c.id, revision: c.revision, action: "send", input: "report" }],
    });
    if (org === "personal")
      f = await artifact({
        op: "share",
        id: f.id,
        revision: f.revision,
        context: ctx,
        grants: [{ organization: "work" }],
      });
    jobs[org] = f;
    db.accounts.push({
      id: `${org}-mail`,
      label: `${org} mail`,
      service: "delivery",
      owner: org,
      scope: [org],
    });
    db.connectorBindings.push({
      organization: org,
      connectorId: c.id,
      origin: "https://mail.example.invalid",
      service: "delivery",
      keyId: `${org}-mail`,
    });
    const found = await h.invoke("runner_skills", { project: projects[org], runner: "codex" });
    skills[org] = found.find((s) => s.name === "report" && s.scope === "Project").folder;
  }
  await h.invoke("write_profile_section", { section: "organizations", value: db });
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  for (const org of ["work", "personal"]) {
    await v.click("Library");
    await v.field("Organization", org);
    await v.find(
      () => v.doc.querySelector(`section[data-organization="${org}"]`),
      "current organization",
    );
    await v.click(`${org} Delivery · workflow · Studio · v1.0.0`);
    await v.click("Configure skill delivery");
    await v.field("Skill project", projects[org]);
    await v.find(
      () => Array.from(v.doc.querySelectorAll("option")).some((o) => o.value === skills[org]),
      "loaded project skill",
    );
    await v.field("Project skill", skills[org]);
    for (const actor of actors) {
      await v.field("Authorized conversation space", actor);
      await v.click("Allow skill delivery");
      await v.find(() => v.doc.querySelector(`li[data-actor="${actor}"]`), "stored actor grant");
    }
  }
  const read = async () => {
    try {
      return (await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  };
  await v.field("Organization", "work");
  await v.click("Workspace");
  let count = 0;
  for (const actor of actors) {
    await v.click(actor === bot ? "Report bot" : "work project");
    await v.click(`Report for ${actor}`);
    const say = async (m) => {
      await v.field("Message", m);
      await v.click("Send");
    };
    await say("리포트 써줘");
    await v.find(() => v.doc.body.textContent.includes("work reporting output"), "default skill");
    assert.equal((await read()).length, count);
    await say("Personal에도 같이 보내줘");
    await v.click("Approve report deliveries");
    count += 2;
    await v.find(() => v.doc.body.textContent.includes("Sent to personal"), "sent both");
    assert.deepEqual(
      (await read()).slice(-2).map((c) => c.account),
      ["work-mail", "personal-mail"],
    );
    await say("Personal에도 같이 보내줘");
    await v.button("Approve report deliveries");
    const route = (
      await h.invoke("skill_delivery", {
        request: { op: "list", workflow: jobs.personal.id, organization: "personal" },
      })
    ).find((r) => r.actor === actor);
    await h.invoke("skill_delivery", {
      request: { op: "remove", id: route.id, organization: "personal", workflow: jobs.personal.id },
    });
    await v.click("Approve report deliveries");
    count++;
    await v.find(() => v.doc.body.textContent.includes("Skipped personal"), "revocation visible");
    const out = await read();
    assert.equal(out.length, count);
    assert.equal(out.at(-1).account, "work-mail");
  }
});
