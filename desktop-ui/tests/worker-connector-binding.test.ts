import assert from "node:assert/strict";
import test from "node:test";
import builtin from "../connectors/registry.json" with { type: "json" };
import type { Artifact } from "../src/features/artifacts/author.ts";
import {
  DIRECT_WORKER_SOURCE,
  MANUAL_HOST_OPTION,
  buildWorkerConnectPayload,
  cloudWorkerConnectors,
  discoveredHostOptions,
  formatWorkerSource,
  mergeWorkerSourceConnectors,
  workerAccountOptions,
  workerConnectorOptions,
} from "../src/features/jobs/worker-policy.ts";
import { type Account, vaultAccountView } from "../src/features/organizations/policy.ts";
import type { Connector } from "../src/lib/connector-spec.ts";
import { textFor } from "../src/lib/translation.ts";

const connectors = builtin as Connector[];
const en = textFor("en");
const ko = textFor("ko");
const direct = { value: "direct", label: "직접 연결" };
const base = { organization: "personal", alias: "dev", name: "Dev server" };

test("only opted-in cloud CLIs are worker sources, with direct SSH first", () => {
  assert.equal(DIRECT_WORKER_SOURCE, "direct");
  assert.deepEqual(
    cloudWorkerConnectors(connectors).map((item) => item.id),
    ["gcp", "oci", "aws"],
  );
  assert.deepEqual(workerConnectorOptions(ko, connectors), [
    direct,
    { value: "gcp", label: "Google Cloud" },
    { value: "oci", label: "Oracle Cloud" },
    { value: "aws", label: "AWS" },
  ]);
  assert.deepEqual(workerConnectorOptions(ko, []), [direct]);
  assert.equal(workerConnectorOptions(en, [])[0]?.label, "Direct connection");
  const custom = { ...connectors[0]!, id: "custom", workerSource: true };
  assert.deepEqual(cloudWorkerConnectors([custom, { ...custom, workerSource: false }]), [custom]);
});

test("detected host labels fall back to the alias and end with advanced manual entry", () => {
  assert.equal(MANUAL_HOST_OPTION, "__manual__");
  assert.deepEqual(discoveredHostOptions(ko, []), []);
  assert.equal(
    discoveredHostOptions(en, [{ alias: "box" }]).at(-1)?.label,
    "Enter manually (advanced)",
  );
  assert.deepEqual(
    discoveredHostOptions(ko, [
      { alias: "dev", label: "Development" },
      { alias: "prod", label: "" },
    ]),
    [
      { value: "dev", label: "Development" },
      { value: "prod", label: "prod" },
      { value: "__manual__", label: "직접 입력 (고급)" },
    ],
  );
});

test("worker labels show the source and optional account without losing unknown connector IDs", () => {
  assert.equal(formatWorkerSource(en, {}, []), "Direct connection");
  assert.equal(formatWorkerSource(ko, {}, []), "직접 연결");
  assert.equal(formatWorkerSource(ko, {}, connectors), "직접 연결");
  assert.equal(
    formatWorkerSource(ko, { connectorId: null, accountId: null }, connectors),
    "직접 연결",
  );
  assert.equal(
    formatWorkerSource(ko, { connectorId: "direct", accountId: "old" }, connectors),
    "직접 연결",
  );
  assert.equal(formatWorkerSource(ko, { connectorId: "oci" }, connectors), "Oracle Cloud");
  assert.equal(
    formatWorkerSource(ko, { connectorId: "gcp", accountId: "team:dev" }, connectors),
    "Google Cloud · team:dev",
  );
  assert.equal(formatWorkerSource(ko, { connectorId: "previous" }, connectors), "previous");
});

test("direct worker requests retain the old IPC shape and discard stale accounts", () => {
  for (const connectorId of [undefined, "", " ", "direct"]) {
    assert.deepEqual(buildWorkerConnectPayload({ ...base, connectorId, accountId: "stale" }), {
      kind: "connect",
      ...base,
    });
  }
});

test("cloud worker requests include only the selected connector and nonempty account", () => {
  assert.deepEqual(buildWorkerConnectPayload({ ...base, connectorId: "aws", accountId: "  " }), {
    kind: "connect",
    ...base,
    connectorId: "aws",
  });
  assert.deepEqual(
    buildWorkerConnectPayload({ ...base, connectorId: "gcp", accountId: " team:dev " }),
    {
      kind: "connect",
      ...base,
      connectorId: "gcp",
      accountId: "team:dev",
    },
  );
});

test("mergeWorkerSourceConnectors includes opted-in artifact connectors without duplicating IDs", () => {
  const artifact = (packageId: string, name: string, workerSource?: boolean): Artifact => ({
    id: `art-${packageId}`,
    revision: 1,
    owner: "personal",
    grants: [],
    origin: null,
    folder: packageId,
    bundle: {
      files: {},
      manifest: {
        schemaVersion: 1,
        packageId,
        name,
        version: "1.0.0",
        kind: "connector",
        baseUrl: "https://cloud.example.invalid",
        workerSource,
      },
    },
  });
  const merged = mergeWorkerSourceConnectors(connectors, [
    artifact("gcp", "Duplicate GCP", true),
    artifact("private-cloud", "Private Cloud", true),
    artifact("slack-copy", "Not Worker", false),
  ]);
  const ids = cloudWorkerConnectors(merged).map((item) => item.id);
  assert.deepEqual(ids, ["gcp", "oci", "aws", "private-cloud"]);
});

test("the account picker offers only accounts the core accepts: neither archived nor waiting for reconnection", () => {
  const saved = (id: string, extra: Partial<Account> = {}): Account => ({
    id,
    label: id,
    owner: "personal",
    scope: ["personal"],
    service: "gcp",
    ...extra,
  });
  const listed = [
    saved("ready"),
    saved("archived", { archived: true }),
    saved("reconnect", { needsReconnect: true }),
  ].map((account) => vaultAccountView(account));
  assert.deepEqual(
    listed.map(({ id, archived, needsReconnect }) => ({ id, archived, needsReconnect })),
    [
      { id: "ready", archived: false, needsReconnect: false },
      { id: "archived", archived: true, needsReconnect: false },
      { id: "reconnect", archived: false, needsReconnect: true },
    ],
  );
  assert.deepEqual(workerAccountOptions(listed, "gcp", "None"), [
    { value: "", label: "None" },
    { value: "ready", label: "ready" },
  ]);
});

test("workerAccountOptions filters active matching connector accounts and formatWorkerSource shows labels", () => {
  const accounts = [
    { id: "acc-1", service: "gcp", label: "Ops GCP", archived: false },
    { id: "acc-2", service: "gcp", label: "Old GCP", archived: true },
    { id: "acc-3", service: "oci", label: "Ops OCI", archived: false },
  ];
  assert.deepEqual(workerAccountOptions(accounts, "gcp", "선택 안 함"), [
    { value: "", label: "선택 안 함" },
    { value: "acc-1", label: "Ops GCP" },
  ]);
  assert.equal(
    formatWorkerSource(ko, { connectorId: "gcp", accountId: "acc-1" }, connectors, accounts),
    "Google Cloud · Ops GCP",
  );
  assert.equal(
    formatWorkerSource(ko, { connectorId: "gcp", accountId: "missing" }, connectors, accounts),
    "Google Cloud · missing",
  );
});
