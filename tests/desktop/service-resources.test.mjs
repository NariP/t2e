import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("F08-09 six installed resource connectors read only their approved organization account into the shared resource list", async (t) => {
  const h = await makeWorkspaceHost(t);
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  const samples = [
    ["githubResources", "GitHub repositories", "octo/work"],
    ["gcpResources", "GCP projects", "Work project"],
    ["vercelResources", "Vercel projects", "Work site"],
    ["oracleResources", "Oracle compartments", "Work compartment"],
    ["sentryResources", "Sentry projects", "Work errors"],
    ["clarityResources", "Clarity insights", "Traffic · sessions"],
  ];
  const settings = {
    current: "personal",
    organizations: [{ id: "personal", name: "Personal", color: "#334455" }],
    accounts: samples.map(([id, label]) => ({
      id,
      owner: "personal",
      service: id,
      label,
      scope: ["personal"],
    })),
    defaults: [],
  };
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  await v.click("Library");
  for (const [id, title, result] of samples) {
    await v.field("Service connector", id);
    await v.click(`Connect ${title}`);
    await v.click("Register artifact");
    await v.click("Connector credentials");
    await v.field("Allow service credentials for this origin", id);
    await v.click("Save credential binding");
    await v.button("Connector credentials");
    if (id === "oracleResources") await v.field("Resource scope", "ocid1.tenancy.oc1..example");
    if (id === "sentryResources") await v.field("Resource scope", "work-team");
    await v.click("List resources");
    await v.find(
      () => Array.from(v.doc.querySelectorAll("table td")).some((c) => c.textContent === result),
      title,
    );
  }
  const requests = (await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(requests.length, 6);
  assert.equal(requests[4].url, "https://sentry.io/api/0/organizations/work-team/projects/");
  assert.deepEqual(
    requests.map((r) => r.account),
    samples.map((s) => s[0]),
  );
  assert.ok(requests.every((r) => r.method === "GET" || r.method.startsWith("CLI-")));
});
