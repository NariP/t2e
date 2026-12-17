import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openApp } from "./app.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const directory = (current) => ({
  current,
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "company-a", name: "Company A", color: "#5971a7" },
  ],
  accounts: [],
  connectorBindings: [],
  defaults: [],
});

test("stored local generation connections stay visible without a submission form or server check", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory("company-a") },
    path: "/#connectors",
  });
  const id = randomUUID();
  await app.backend.invoke("mutate_app_record", {
    key: "providers",
    id,
    value: {
      id,
      org: "company-a",
      label: "Studio Mac",
      service: "comfyui",
      accountId: "",
      model: "workflow",
    },
    expected: null,
  });
  const view = await app.restart();
  await view.find(
    () => view.doc.querySelector(".connector-rows")?.textContent.includes("Studio Mac"),
    "stored connection",
  );
  assert.ok(!view.doc.querySelector('[aria-label="생성 요청"]'));
  assert.ok(!app.backend.calls.some((c) => c.command.startsWith("provider_")));
  const rows = await app.backend.invoke("read_app_data", { key: "providers" });
  assert.equal(rows[0].id, id);
});
