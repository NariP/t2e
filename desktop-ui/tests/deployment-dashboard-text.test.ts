import assert from "node:assert/strict";
import { test } from "node:test";
import { moreInDashboard } from "../src/components/deployment-dashboard-policy.ts";
import { textFor } from "../src/lib/translation.ts";

test("the chat deployment card says how many more connections the dashboard holds, in both languages", () => {
  assert.equal(moreInDashboard(textFor("en"), 1), "1 more connection is in the dashboard.");
  assert.equal(moreInDashboard(textFor("en"), 4), "4 more connections are in the dashboard.");
  assert.equal(moreInDashboard(textFor("ko"), 1), "나머지 1개 연결은 대시보드에서 확인하세요.");
  assert.equal(moreInDashboard(textFor("ko"), 4), "나머지 4개 연결은 대시보드에서 확인하세요.");
});

import { resolve } from "node:path";

import { buildUi, mountDesktop } from "../../tests/desktop/dom-fixture.mjs";

const bundle = buildUi({
  stdin: {
    contents: `
 import {createRoot} from "react-dom/client";import {flushSync} from "react-dom";
 const root=createRoot(document.getElementById("root"));
 import {setDisplayLanguage} from "@/lib/error-text";
 import {DeploymentDashboard} from "@/components/deployment-dashboard";
 import {CloudBuildApprovals} from "@/components/cloud-build-approvals";
 import {CloudReleases} from "@/components/cloud-releases";
 import {GitHubActions} from "@/components/github-actions";
 import {ServerDeployment} from "@/components/server-deployment";
 const props={org:"personal",accountId:"fixture"};
 window.display=(language,screen)=>{
  setDisplayLanguage(language);
  const screens={
    dashboard:<DeploymentDashboard org="personal" active={false}/>,
    builds:<CloudBuildApprovals {...props} project="demo"/>,
    releases:<CloudReleases {...props} service="oci"/>,
    workflows:<GitHubActions {...props} repo="sample/example"/>,
    server:<ServerDeployment org="personal" canExecute={false}/>
  };
  flushSync(()=>root.render(screens[screen]));return document.body.innerHTML;
 };`,
    loader: "tsx",
    resolveDir: resolve(import.meta.dirname, ".."),
  },
  alias: { "@": resolve(import.meta.dirname, "../src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  loader: {
    ".css": "empty",
    ".md": "text",
    ".webp": "dataurl",
    ".png": "dataurl",
    ".svg": "dataurl",
    ".woff2": "empty",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
});

for (const [screen, en, ko] of [
  ["dashboard", "Deployment dashboard", "배포 대시보드"],
  ["builds", "Builds waiting for approval", "빌드 승인 대기"],
  ["releases", "Run and approve deployments", "배포 실행·승인"],
  ["workflows", "Refresh GitHub Actions", "GitHub Actions 새로고침"],
  ["server", "Deploy Compose servers on your Mac.", "Compose 서버 배포는 Mac에서 진행해 주세요."],
]) {
  test(`the ${screen} screen uses the display language`, async (ctx) => {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      { invoke: async () => null },
      { path: screen === "server" ? "/remote" : "/" },
    );
    ctx.after(() => view.close());
    const show = view.doc.defaultView.display;
    assert.ok(show("ko", screen).includes(ko), ko);
    assert.ok(show("en", screen).includes(en), en);
  });
}

import deployments from "../../src-tauri/declarations/deployment-services.json" with {
  type: "json",
};
test("console hosts and the saved workflow key follow the dashboard declaration", () => {
  assert.equal(deployments.ui.linkKey, "github");
  assert.equal(deployments.ui.workflowActivity, "T2E · github_actions");
  assert.deepEqual(deployments.services.flatMap((s) => s.consoleHosts).sort(), [
    "cloud.oracle.com",
    "console.cloud.google.com",
    "github.com",
    "vercel.com",
  ]);
  assert.equal(deployments.ui.kinds.jobs.en, "Cloud Run jobs");
  assert.equal(deployments.ui.kinds.jobs.ko, "Cloud Run 작업");
});
