import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { outsideAttempts } from "../fixtures/network-guard.mjs";
import { openApp } from "./app.mjs";
import { dom, ledger, organizations, until } from "./conversation-helpers.mjs";
import { fakeClis } from "./dev-tools-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

const GCP = "1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a";
const VERCEL = "2e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6b";
const ORACLE = "3f4a5b6c-7d8e-4f9a-0b1c-2d3e4f5a6b7c";
const account = (id, label, service, identity, serviceScope = "") => ({
  id,
  owner: "personal",
  scope: ["personal"],
  label,
  service,
  identity,
  serviceScope,
  connectionKind: "cli",
  kind: "cli",
  archived: false,
});

async function deploymentApp(t, responses, extra = [], env = {}) {
  const root = await mkdtemp(join(tmpdir(), "t2e-deploy-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  const bin = await fakeClis(root, ["gcloud", "vercel", "oci", "gh"], responses);
  const app = await openApp(t, {
    root,
    language: "ko",
    visible: true,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, ...env },
    sections: {
      organizations: {
        ...organizations,
        current: "personal",
        accounts: [
          account(GCP, "Studio GCP", "gcp", "ops@example.invalid", "studio"),
          account(VERCEL, "Web Vercel", "vercel", "web-team"),
          account(ORACLE, "Oracle Ops", "oci", "DEFAULT", "ocid1.compartment.oc1..fixture"),
          ...extra,
        ],
      },
    },
  });
  const manifest = JSON.parse(
    await readFile(resolve("addons/deployment-dashboard/artifact.json"), "utf8"),
  );
  const panel = JSON.parse(
    await readFile(resolve("addons/deployment-dashboard/panels/deployments.json"), "utf8"),
  );
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:bundled/deployment-dashboard",
      context: { organization: "personal" },
      bundle: { manifest, files: { "panels/deployments.json": panel } },
    },
  });
  return app;
}

const httpCalls = (app) => ledger(app, "fixture-http-calls.jsonl");
const cliCalls = (app) => ledger(app, "fixture-cli-calls.jsonl");
const json = (v) => JSON.parse(JSON.stringify(v));
const native = (app, name) =>
  json(app.backend.calls.filter((c) => c.command === name).map((c) => c.args));
async function dashboard(app) {
  const view = await app.restart();
  const ui = dom(view);
  ui.w.location.hash = "deployments";
  await ui.shows("배포 대시보드");
  return { view, ui };
}
const gcloud = (rest, out) => ({ cli: "gcloud", args: rest, out });
const list = (kind) =>
  kind === "instances" ? ["compute", "instances", "list"] : ["run", kind, "list"];
const scoped = (kind) => [
  ...list(kind),
  "--account",
  "ops@example.invalid",
  "--project",
  "studio",
  "--limit=50",
  "--format",
  "*",
  "--quiet",
];
const ID = "8c1f2e3d-4a5b-4c6d-9e7f-0a1b2c3d4e5f";
const BUILD = "https://cloudbuild.googleapis.com/v1/projects/studio/locations/global/builds";
const build = (state) => ({
  id: ID,
  projectId: "studio",
  status: state === "PENDING" ? "PENDING" : "QUEUED",
  createTime: "2026-12-10T01:00:00Z",
  buildTriggerId: "release-trigger",
  approval: { state, ...(state === "APPROVED" ? { result: { decision: "APPROVED" } } : {}) },
  substitutions: { BRANCH_NAME: "main", COMMIT_SHA: "a".repeat(40), REPO_NAME: "web-app" },
});

test("the deployment dashboard reads Cloud Run, jobs and VMs for a GCP project and approves a waiting Cloud Build only after the confirmation dialog", async (t) => {
  const app = await deploymentApp(t, [
    gcloud(
      [
        "projects",
        "list",
        "--account",
        "ops@example.invalid",
        "--limit=50",
        "--format=json(projectId,name,lifecycleState)",
      ],
      [{ projectId: "studio", name: "Studio", lifecycleState: "ACTIVE" }],
    ),
    gcloud(scoped("services"), [
      {
        metadata: { name: "web-api", labels: { "cloud.googleapis.com/location": "us-east1" } },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      },
    ]),
    gcloud(scoped("jobs"), []),
    gcloud(scoped("instances"), [
      { id: "4", name: "small-vm", status: "RUNNING", zone: "projects/studio/zones/us-east1-b" },
    ]),
    gcloud(
      ["auth", "print-access-token", "--account", "ops@example.invalid", "--quiet"],
      "synthetic-google-token\n",
    ),
  ]);
  await writeFile(
    join(app.root, "fixture-http.json"),
    JSON.stringify([
      {
        method: "GET",
        url: "https://cloudbuild.googleapis.com/v2/projects/studio/locations?*",
        bearer: "synthetic-google-token",
        body: { locations: [{ locationId: "us-east1", displayName: "South Carolina" }] },
      },
      {
        method: "GET",
        url: `${BUILD}?*`,
        bearer: "synthetic-google-token",
        body: { builds: [build("PENDING")] },
      },
      {
        method: "POST",
        url: "https://cloudresourcemanager.googleapis.com/v1/projects/studio:testIamPermissions*",
        bearer: "synthetic-google-token",
        body: { permissions: ["cloudbuild.builds.approve"] },
      },
      {
        method: "GET",
        url: `${BUILD}/${ID}?*`,
        bearer: "synthetic-google-token",
        body: build("PENDING"),
      },
      {
        method: "POST",
        url: `${BUILD}/${ID}:approve?*`,
        bearer: "synthetic-google-token",
        body: { name: "operations/approve", done: false },
      },
      {
        method: "GET",
        url: `${BUILD}/${ID}?*`,
        bearer: "synthetic-google-token",
        after: `${BUILD}/${ID}:approve?fields=name%2Cdone%2Cerror.code`,
        body: build("APPROVED"),
      },
      {
        method: "GET",
        url: `${BUILD}?*`,
        bearer: "synthetic-google-token",
        after: `${BUILD}/${ID}:approve?fields=name%2Cdone%2Cerror.code`,
        body: { builds: [] },
      },
    ]),
  );
  const { view, ui } = await dashboard(app);
  await ui.click("Studio GCP 새로고침");
  await ui.click("Studio");
  await ui.shows("web-api");
  await ui.shows("small-vm");
  await ui.shows("빌드 승인 대기");
  assert.deepEqual(
    (await cliCalls(app))
      .filter((c) => c.args[0] !== "auth")
      .map((c) => c.args.slice(0, 3).join(" ")),
    ["projects list --account", "run services list", "run jobs list", "compute instances list"],
  );
  await ui.click("거절");
  await ui.shows("이 빌드를 거절할까요?");
  await ui.click("취소");
  await until(() => !ui.text().includes("이 빌드를 거절할까요?"), "dialog closed");
  await ui.click("승인");
  await ui.shows("이 빌드를 승인할까요?");
  assert.ok(ui.text().includes("Personal · Studio GCP"));
  const approve = `${BUILD}/${ID}:approve?fields=name%2Cdone%2Cerror.code`;
  assert.equal(
    (await httpCalls(app)).filter((c) => c.url === approve).length,
    0,
    "nothing is sent before confirming",
  );
  await ui.click("승인하고 빌드 시작");
  await ui.shows("승인이 반영됐어요. 빌드·배포 완료를 뜻하지는 않아요.");
  await ui.shows("이 리전에 승인 대기 중인 빌드가 없어요.");
  const posts = (await httpCalls(app)).filter((c) => c.url === approve);
  assert.deepEqual(
    posts.map((c) => [c.bearer, c.body]),
    [["synthetic-google-token", { approvalResult: { decision: "APPROVED" } }]],
  );
  const base = {
    org: "personal",
    accountId: GCP,
    project: "studio",
    region: "global",
    buildId: ID,
  };
  assert.deepEqual(native(app, "cloud_build_prepare"), [
    { ...base, decision: "REJECTED" },
    { ...base, decision: "APPROVED" },
  ]);
  const [commit] = native(app, "cloud_build_commit");
  assert.equal(commit.org, "personal");
  assert.equal(commit.accountId, GCP);
  assert.equal(native(app, "cloud_build_commit").length, 1);
  assert.ok(
    native(app, "deployment_dashboard").some(
      (c) => c.accountId === GCP && c.target === "studio" && c.refresh === true,
    ),
  );
});

const SCOPE = "ocid1.compartment.oc1..fixture";
const PIPE = "ocid1.devopsdeploypipeline.oc1..release";
const DEP = "ocid1.devopsdeployment.oc1..run1";
const STAGE = "ocid1.devopsdeploystage.oc1..gate";
const oci = (args, out) => ({
  cli: "oci",
  args: [
    ...args,
    "--profile",
    "DEFAULT",
    "--auth",
    "api_key",
    "--output",
    "json",
    "--no-retry",
    "--connection-timeout",
    "5",
    "--read-timeout",
    "15",
  ],
  out,
});
const pipeline = {
  id: PIPE,
  "display-name": "Release pipeline",
  "lifecycle-state": "ACTIVE",
  "compartment-id": SCOPE,
};
const waiting = {
  id: DEP,
  "display-name": "Release run",
  "lifecycle-state": "IN_PROGRESS",
  "deploy-pipeline-id": PIPE,
  "compartment-id": SCOPE,
  "deployment-execution-progress": {
    "deploy-stage-execution-progress": {
      gate: {
        "deploy-stage-type": "MANUAL_APPROVAL",
        status: "IN_PROGRESS",
        "deploy-stage-id": STAGE,
        "deploy-stage-display-name": "Production gate",
      },
    },
  },
};

test("the dashboard shows Vercel deployments and Oracle VMs, and the Oracle release runs a pipeline and approves a manual stage only after each confirmation", async (t) => {
  const app = await deploymentApp(t, [
    { cli: "vercel", args: ["whoami"], out: "web-team\n" },
    {
      cli: "vercel",
      args: ["api", "/v6/deployments?limit=30", "--method", "GET", "--raw"],
      out: {
        deployments: [
          {
            uid: "dpl_1",
            name: "Web site",
            state: "READY",
            created: 1765400000000,
            target: "production",
          },
        ],
      },
    },
    {
      cli: "oci",
      args: [
        "compute",
        "instance",
        "list",
        "--profile",
        "DEFAULT",
        "--auth",
        "api_key",
        "--compartment-id",
        SCOPE,
        "--limit",
        "50",
        "--output",
        "json",
        "--query",
        "*",
      ],
      out: [
        {
          id: "ocid1.instance.oc1..vm",
          name: "Oracle sandbox",
          state: "RUNNING",
          region: "us-ashburn-1",
          shape: "VM.Standard.E4",
        },
      ],
    },
    oci(["devops", "deploy-pipeline", "list", "--compartment-id", SCOPE, "--limit", "50"], {
      data: { items: [pipeline] },
    }),
    oci(
      [
        "devops",
        "deployment",
        "list",
        "--compartment-id",
        SCOPE,
        "--limit",
        "30",
        "--sort-order",
        "DESC",
      ],
      { data: { items: [waiting] } },
    ),
    oci(["devops", "deploy-pipeline", "get", "--pipeline-id", PIPE], { data: pipeline }),
    oci(["devops", "deploy-stage", "list", "--pipeline-id", PIPE, "--limit", "100"], {
      data: {
        items: [{ "display-name": "Production gate", "deploy-stage-type": "MANUAL_APPROVAL" }],
      },
    }),
    oci(["devops", "deployment", "create-pipeline-deployment", "--pipeline-id", PIPE], {
      data: {
        id: "ocid1.devopsdeployment.oc1..run2",
        "display-name": "Release run 2",
        "lifecycle-state": "ACCEPTED",
        "compartment-id": SCOPE,
      },
    }),
    oci(["devops", "deployment", "get", "--deployment-id", DEP], { data: waiting }),
    oci(["devops", "deploy-stage", "get", "--stage-id", STAGE], {
      data: {
        id: STAGE,
        "deploy-pipeline-id": PIPE,
        "deploy-stage-type": "MANUAL_APPROVAL",
        "compartment-id": SCOPE,
      },
    }),
    oci(
      [
        "devops",
        "deployment",
        "approve",
        "--deployment-id",
        DEP,
        "--stage-id",
        STAGE,
        "--action",
        "APPROVE",
        "--reason",
        "Checked release notes",
      ],
      {},
    ),
  ]);
  const { view, ui } = await dashboard(app);
  await ui.click("Web Vercel 새로고침");
  await ui.shows("Web site");
  await ui.click("Oracle Ops 새로고침");
  await ui.shows("Oracle sandbox");
  const oracle = await until(
    () => ui.all(".deployment-account").find((el) => el.textContent.includes("Oracle Ops")),
    "Oracle card",
  );
  oracle.querySelector("details.release-controls").open = true;
  await ui.shows("Release pipeline");
  await ui.shows("Production gate");
  const created = () =>
    cliCalls(app).then((rows) => rows.filter((c) => c.args[2] === "create-pipeline-deployment"));
  await ui.click("배포하기");
  await ui.shows("확인하고 배포");
  assert.ok(ui.text().includes("Production gate · MANUAL_APPROVAL"));
  await ui.click("취소");
  await until(() => !ui.text().includes("확인하고 배포"), "dialog closed");
  assert.equal((await created()).length, 0, "cancel sends nothing");
  await ui.click("배포하기");
  await ui.click("확인하고 배포");
  await until(async () => (await created()).length === 1, "pipeline run sent once");
  await ui.shows("서비스가 요청을 접수했어요.");
  await ui.shows("요청 대상 ocid1.devopsdeployment.oc1..run2");
  await view.field("승인·거절 사유", "Checked release notes");
  await ui.click("승인");
  await ui.click("확인하고 승인");
  const approved = await until(async () => {
    const rows = (await cliCalls(app)).filter((c) => c.args[2] === "approve");
    return rows.length ? rows : null;
  }, "stage approval sent");
  assert.deepEqual(
    approved.map((c) => c.args.slice(0, 11)),
    [
      [
        "devops",
        "deployment",
        "approve",
        "--deployment-id",
        DEP,
        "--stage-id",
        STAGE,
        "--action",
        "APPROVE",
        "--reason",
        "Checked release notes",
      ],
    ],
  );
  const prepares = native(app, "cloud_release_prepare");
  assert.deepEqual(
    prepares.map((c) => [c.org, c.accountId, c.request]),
    [
      ["personal", ORACLE, { action: "oracle_run", pipeline: PIPE }],
      ["personal", ORACLE, { action: "oracle_run", pipeline: PIPE }],
      [
        "personal",
        ORACLE,
        {
          action: "oracle_approve",
          deployment: DEP,
          stage: STAGE,
          approve: true,
          reason: "Checked release notes",
        },
      ],
    ],
  );
  assert.equal(native(app, "cloud_release_commit").length, 2);
  assert.ok(
    native(app, "cloud_release_list").every((c) => c.org === "personal" && c.accountId === ORACLE),
  );
});

const GH = "4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c7d";
const API = "https://api.github.com/repos/demo/example";
const SHA = "b".repeat(40);
const workflowYaml = Buffer.from(
  "on:\n  workflow_dispatch:\n    inputs:\n      target:\n        type: choice\n        options: [staging, production]\n        required: true\n        default: staging\njobs: {}\n",
).toString("base64");
const run = {
  id: 6,
  name: "Release",
  display_title: "Release 1.4",
  status: "waiting",
  head_branch: "main",
  head_sha: SHA,
  run_attempt: 1,
  event: "push",
  updated_at: "2026-12-10T02:00:00Z",
};

test("GitHub Actions lists a repository's workflows and waiting deployments, approves an environment and dispatches a workflow only after each confirmation", async (t) => {
  const app = await deploymentApp(
    t,
    [
      {
        cli: "gh",
        args: ["auth", "token", "--hostname", "github.com", "--user", "octo"],
        out: "synthetic-gh-token\n",
      },
    ],
    [account(GH, "Octo GitHub", "github", "octo@github.com", "demo/example")],
  );
  const approve = `${API}/actions/runs/6/pending_deployments`;
  const get = (url, body, after) => ({
    method: "GET",
    url,
    bearer: "synthetic-gh-token",
    body,
    ...(after ? { after } : {}),
  });
  await writeFile(
    join(app.root, "fixture-http.json"),
    JSON.stringify([
      get("https://api.github.com/user", { login: "octo" }),
      get(API, {
        full_name: "demo/example",
        default_branch: "main",
        permissions: { push: true },
        pushed_at: "2026-12-10T00:00:00Z",
      }),
      get(`${API}/actions/workflows?per_page=100`, {
        total_count: 1,
        workflows: [
          { id: 3, name: "Release", path: ".github/workflows/release.yml", state: "active" },
        ],
      }),
      get(`${API}/actions/runs?per_page=20`, { total_count: 1, workflow_runs: [run] }),
      get(`${API}/actions/runs?status=waiting&per_page=20`, {
        total_count: 1,
        workflow_runs: [run],
      }),
      get(`${API}/actions/runs/6`, run),
      get(approve, [
        {
          environment: { id: 9, name: "Production" },
          current_user_can_approve: true,
          wait_timer: 0,
        },
      ]),
      { method: "POST", url: approve, bearer: "synthetic-gh-token", body: [] },
      get(
        `${API}/actions/runs?status=waiting&per_page=20`,
        { total_count: 0, workflow_runs: [] },
        approve,
      ),
      get(`${API}/actions/workflows/3`, {
        id: 3,
        name: "Release",
        path: ".github/workflows/release.yml",
        state: "active",
      }),
      get(`${API}/contents/%2Egithub/workflows/release%2Eyml?*`, {
        encoding: "base64",
        content: workflowYaml,
      }),
      get(`${API}/git/ref/heads/main`, { ref: "refs/heads/main" }),
      get(`${API}/commits/main`, { sha: SHA }),
      {
        method: "POST",
        url: `${API}/actions/workflows/3/dispatches`,
        bearer: "synthetic-gh-token",
        status: 204,
        body: null,
      },
    ]),
  );
  const { view, ui } = await dashboard(app);
  await ui.click("Octo GitHub 새로고침");
  await ui.click("demo/example");
  await ui.shows("배포 승인 대기");
  await ui.shows("Production");
  const posts = async (url) =>
    (await httpCalls(app)).filter((c) => c.method === "POST" && c.url === url);
  await ui.click("거절");
  await ui.shows("확인하고 거절");
  await ui.click("취소");
  await until(() => !ui.text().includes("확인하고 거절"), "dialog closed");
  await ui.click("승인");
  await ui.shows("확인하고 승인");
  assert.equal((await posts(approve)).length, 0, "nothing is sent before confirming");
  await ui.click("확인하고 승인");
  await ui.shows("GitHub이 배포 검토 결과를 접수했어요.");
  assert.deepEqual(
    (await posts(approve)).map((c) => [c.bearer, c.body]),
    [
      [
        "synthetic-gh-token",
        {
          environment_ids: [9],
          state: "approved",
          comment: "Reviewed and explicitly confirmed in T2E",
        },
      ],
    ],
  );
  await ui.choose("배포 워크플로", "Release");
  ui.type(
    await until(
      () => view.doc.querySelector('input[aria-label="실행 브랜치 또는 태그"]'),
      "reference",
    ),
    "main",
  );
  await ui.click("실행 옵션");
  await ui.choose("target", "production");
  await ui.click("실행하기");
  await ui.shows("확인하고 실행");
  const dispatch = `${API}/actions/workflows/3/dispatches`;
  assert.equal((await posts(dispatch)).length, 0);
  await ui.click("확인하고 실행");
  await ui.shows("GitHub이 실행 요청을 접수했어요.");
  assert.deepEqual(
    (await posts(dispatch)).map((c) => c.body),
    [{ ref: "main", inputs: { target: "production" } }],
  );
  const base = { org: "personal", accountId: GH };
  assert.deepEqual(
    native(app, "github_actions_prepare").map((c) => ({ ...c, request: { ...c.request } })),
    [
      {
        ...base,
        request: { repo: "demo/example", action: "rejected", runId: 6, environmentId: 9 },
      },
      {
        ...base,
        request: { repo: "demo/example", action: "approved", runId: 6, environmentId: 9 },
      },
      {
        ...base,
        request: {
          repo: "demo/example",
          action: "dispatch",
          workflowId: 3,
          reference: "main",
          inputs: { target: "production" },
        },
      },
    ],
  );
  assert.equal(native(app, "github_actions_commit").length, 2);
  assert.deepEqual(native(app, "github_actions_schema").at(-1), {
    ...base,
    repo: "demo/example",
    workflowId: 3,
    reference: "main",
  });
  assert.ok(
    native(app, "github_actions_list").every(
      (c) => c.repo === "demo/example" && c.accountId === GH,
    ),
  );
});

const VERCEL_KEY = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";

async function vercelMockServer(t) {
  const requests = [];
  const deployment = {
    id: "dpl_prod_1",
    uid: "dpl_prod_1",
    name: "web-frontend",
    projectId: "prj_web_1",
    readyState: "READY",
    target: "production",
    meta: {
      githubCommitRef: "main",
      githubCommitSha: "c0ffee1234567890abcdef1234567890abcdef12",
    },
  };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      requests.push({
        method: req.method,
        pathname: url.pathname,
        search: url.search,
        authorization: req.headers.authorization ?? "",
        body: rawBody ? JSON.parse(rawBody) : null,
      });
      const send = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "GET" && url.pathname === "/v6/deployments") {
        return send(200, { deployments: [deployment], pagination: {} });
      }
      if (req.method === "GET" && url.pathname === "/v13/deployments/dpl_prod_1") {
        return send(200, deployment);
      }
      if (req.method === "GET" && url.pathname === "/v9/projects/prj_web_1") {
        return send(200, { id: "prj_web_1", name: "web-frontend" });
      }
      if (req.method === "POST" && url.pathname === "/v10/projects/prj_web_1/promote/dpl_prod_1") {
        return send(200, {});
      }
      return send(404, { error: { message: "not found" } });
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  cleanup(
    t,
    () =>
      new Promise((resolveClose) => {
        server.closeAllConnections?.();
        server.close(resolveClose);
      }),
  );
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

const vercelApiAccount = {
  id: VERCEL_KEY,
  owner: "personal",
  scope: ["personal"],
  label: "Vercel API Release",
  service: "vercel",
  identity: "web-team",
  serviceScope: "team_fixture",
  connectionKind: "api-key",
  kind: "api-key",
  secretRef: VERCEL_KEY,
  archived: false,
};

async function vercelApiApp(t, env = {}) {
  const app = await deploymentApp(t, [], [vercelApiAccount], env);
  await app.backend.invoke("vault_control", { action: "initialize" });
  await app.backend.invoke("store_key", { id: VERCEL_KEY, value: "synthetic-vercel-token" });
  const created = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "personal" },
      bundle: {
        manifest: {
          schemaVersion: 1,
          kind: "connector",
          packageId: "resources-vercel",
          name: "Vercel projects",
          version: "1.0.0",
          requiresAuth: true,
          provider: "cloudResources",
          baseUrl: "https://api.vercel.com",
          actions: [
            { id: "vercel", title: "List resources", operation: "read", path: "/v9/projects" },
          ],
        },
        files: {},
      },
    },
  });
  const directory = await app.backend.invoke("read_profile_section", {
    section: "organizations",
  });
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      ...directory,
      connectorBindings: [
        ...(directory.connectorBindings ?? []),
        {
          connectorId: created.id,
          organization: "personal",
          origin: "https://api.vercel.com",
          service: "vercel",
          keyId: VERCEL_KEY,
        },
      ],
    },
  });
  return app;
}

const refreshVercel = (app) =>
  app.backend.invoke("deployment_dashboard", {
    org: "personal",
    accountId: VERCEL_KEY,
    target: null,
    refresh: true,
  });

test("F13-08 Vercel API inventory reads the local API base and never reaches the internet", async (t) => {
  const api = await vercelMockServer(t);
  const app = await vercelApiApp(t, { T2E_VERCEL_API_BASE: api.baseUrl });
  const inventory = await refreshVercel(app);
  assert.equal(inventory.error, null);
  assert.deepEqual(
    api.requests.map((r) => [r.method, r.pathname, r.search, r.authorization]),
    [["GET", "/v6/deployments", "?limit=30&teamId=team_fixture", "Bearer synthetic-vercel-token"]],
  );
  assert.deepEqual(outsideAttempts(), []);
  assert.equal((await httpCalls(app)).length, 0);
});

test("F13-08 without a local API base Vercel API reads reach only the transport double", async (t) => {
  const app = await vercelApiApp(t);
  const inventory = await refreshVercel(app);
  assert.ok(inventory.error);
  await assert.rejects(
    app.backend.invoke("cloud_release_list", { org: "personal", accountId: VERCEL_KEY }),
  );
  assert.deepEqual(
    (await httpCalls(app)).map((c) => [c.method, c.url, c.bearer]),
    [
      [
        "GET",
        "https://api.vercel.com/v6/deployments?limit=30&teamId=team_fixture",
        "synthetic-vercel-token",
      ],
      [
        "GET",
        "https://api.vercel.com/v6/deployments?limit=30&teamId=team_fixture",
        "synthetic-vercel-token",
      ],
    ],
  );
  assert.deepEqual(outsideAttempts(), []);
});

test("F13-08 Vercel release lists deployments from a local loopback API and promotes only after explicit confirmation", async (t) => {
  const api = await vercelMockServer(t);
  const app = await vercelApiApp(t, { T2E_VERCEL_API_BASE: api.baseUrl });
  const { ui } = await dashboard(app);
  const card = await until(
    () => ui.all(".deployment-account").find((el) => el.textContent.includes("Vercel API Release")),
    "Vercel API card",
  );
  card.querySelector("details.release-controls").open = true;
  await ui.shows("web-frontend");
  await ui.shows("dpl_prod_1");
  assert.equal((await httpCalls(app)).length, 0, "no external http calls");
  assert.equal((await cliCalls(app)).length, 0, "no cli calls");

  const posts = () => api.requests.filter((r) => r.method === "POST");
  await ui.click("서비스에 적용");
  await ui.shows("확인하고 적용");
  assert.ok(ui.text().includes("Personal · Vercel API Release"));
  assert.ok(ui.text().includes("선택한 운영 배포로 도메인 변경"));
  assert.equal(posts().length, 0, "prepare sends no mutating POST");

  await ui.click("취소");
  await until(() => !ui.text().includes("확인하고 적용"), "dialog closed");
  assert.equal(posts().length, 0, "cancel sends no mutating POST");

  await ui.click("서비스에 적용");
  await ui.shows("확인하고 적용");
  assert.equal(posts().length, 0, "re-prepare sends no mutating POST before confirming");

  await ui.click("확인하고 적용");
  await ui.shows("서비스가 요청을 접수했어요.");
  await ui.shows("요청 대상 dpl_prod_1");
  await until(() => posts().length === 1, "promote mutation sent once");

  assert.deepEqual(posts(), [
    {
      method: "POST",
      pathname: "/v10/projects/prj_web_1/promote/dpl_prod_1",
      search: "?teamId=team_fixture",
      authorization: "Bearer synthetic-vercel-token",
      body: {},
    },
  ]);
  assert.ok(
    api.requests.every(
      (r) =>
        r.authorization === "Bearer synthetic-vercel-token" &&
        r.search.includes("teamId=team_fixture"),
    ),
  );
  assert.deepEqual(
    native(app, "cloud_release_prepare").map((c) => [c.org, c.accountId, c.request]),
    [
      ["personal", VERCEL_KEY, { action: "vercel_promote", deployment: "dpl_prod_1" }],
      ["personal", VERCEL_KEY, { action: "vercel_promote", deployment: "dpl_prod_1" }],
    ],
  );
  assert.equal(native(app, "cloud_release_commit").length, 1);
  assert.ok(
    native(app, "cloud_release_list").every(
      (c) => c.org === "personal" && c.accountId === VERCEL_KEY,
    ),
  );
  assert.equal((await httpCalls(app)).length, 0);
});
