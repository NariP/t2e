import { randomUUID } from "node:crypto";
import test from "node:test";
import { openApp } from "./app.mjs";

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

test("a stored local generation connection is listed among the connectors after reopening", async (t) => {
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
});
