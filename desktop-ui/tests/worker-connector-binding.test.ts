import assert from "node:assert/strict";
import test from "node:test";
import builtin from "../connectors/registry.json" with { type: "json" };
import {
  DIRECT_WORKER_SOURCE,
  MANUAL_HOST_OPTION,
  buildWorkerConnectPayload,
  cloudWorkerConnectors,
  discoveredHostOptions,
  formatWorkerSource,
  workerConnectorOptions,
} from "../src/features/jobs/worker-policy.ts";
import type { Connector } from "../src/lib/connector-spec.ts";

const connectors = builtin as Connector[];
const direct = { value: "direct", label: "직접 연결" };
const base = { organization: "personal", alias: "dev", name: "Dev server" };

test("only opted-in cloud CLIs are worker sources, with direct SSH first", () => {
  assert.equal(DIRECT_WORKER_SOURCE, "direct");
  assert.deepEqual(
    cloudWorkerConnectors(connectors).map((item) => item.id),
    ["gcp", "oci", "aws"],
  );
  assert.deepEqual(workerConnectorOptions(connectors), [
    direct,
    { value: "gcp", label: "Google Cloud" },
    { value: "oci", label: "Oracle Cloud" },
    { value: "aws", label: "AWS" },
  ]);
  assert.deepEqual(workerConnectorOptions([]), [direct]);
  const custom = { ...connectors[0]!, id: "custom", workerSource: true };
  assert.deepEqual(cloudWorkerConnectors([custom, { ...custom, workerSource: false }]), [custom]);
});

test("detected host labels fall back to the alias and end with advanced manual entry", () => {
  assert.equal(MANUAL_HOST_OPTION, "__manual__");
  assert.deepEqual(discoveredHostOptions([]), []);
  assert.deepEqual(
    discoveredHostOptions([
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
  assert.equal(formatWorkerSource({}, connectors), "직접 연결");
  assert.equal(formatWorkerSource({ connectorId: null, accountId: null }, connectors), "직접 연결");
  assert.equal(
    formatWorkerSource({ connectorId: "direct", accountId: "old" }, connectors),
    "직접 연결",
  );
  assert.equal(formatWorkerSource({ connectorId: "oci" }, connectors), "Oracle Cloud");
  assert.equal(
    formatWorkerSource({ connectorId: "gcp", accountId: "team:dev" }, connectors),
    "Google Cloud · team:dev",
  );
  assert.equal(formatWorkerSource({ connectorId: "previous" }, connectors), "previous");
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
