import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { addOrganization, emptyDirectory } from "../src/features/organizations/policy.ts";

for (const language of ["en", "ko"] as const) {
  test(`external connection and pairing ${language}`, async (t) => {
    const actions: string[] = [];
    let externalUrl: string | null = null;
    const view = await renderComponent(t, {
      language,
      setup: `import { act as runUpdate } from "react";
      window.runUpdate = runUpdate;
      import { RemoteSettings } from "./components/remote-settings";
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{id:"personal",name:"Personal"},{id:"work",name:"Work"}]);`,
      component: "<RemoteSettings />",
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "plugin:event|listen") return 1;
        if (cmd === "workspace_query")
          return { projects: [], sessions: [], bots: [], approvals: [] };
        if (cmd === "read_profile_section" && args.section === "organizations") {
          const directory = addOrganization(emptyDirectory(), "work", "Work");
          directory.current = "personal";
          return directory;
        }
        if (cmd !== "remote_control") return null;
        const action = args.action as { kind: string };
        actions.push(action.kind);
        if (action.kind === "externalEnable") externalUrl = "https://a.ts.net";
        return { url: null, externalUrl, devices: [] };
      },
    });
    const update = (
      view.doc.defaultView as unknown as {
        runUpdate: (handler: () => Promise<void>) => Promise<void>;
      }
    ).runUpdate;
    const label = language === "en" ? "External connection" : "외부 연결";
    await view.find(() => view.doc.querySelector('[role="switch"]:not(:disabled)'), "ready");
    assert.ok(view.doc.body.textContent?.includes(label));
    const adminHint =
      language === "en"
        ? "Make sure HTTPS and Funnel are turned on in your Tailscale admin settings first."
        : "먼저 Tailscale 관리자 설정(DNS · Access Controls)에서 HTTPS와 Funnel이 켜져 있는지 확인해 주세요.";
    assert.ok(view.doc.body.textContent?.includes(adminHint));
    const toggle = language === "en" ? "Turn on external connection" : "외부 연결 켜기";
    await update(() => view.click(toggle));
    await view.find(() => view.doc.body.textContent?.includes("https://a.ts.net"), "address");
    const restore =
      language === "en"
        ? "Start external connection when the app opens"
        : "앱을 열 때 외부 연결 자동 시작";
    await update(() => view.click(restore));
    await view.find(() => actions.includes("externalRestoreOnLaunch"), "restore");
    await view.find(
      () => view.doc.querySelector('[role="checkbox"]:not(:disabled)'),
      "organizations",
    );
    const checkbox = view.doc.querySelector('[role="checkbox"]')!;
    if (checkbox.getAttribute("aria-checked") !== "true")
      await update(() => view.user.click(checkbox));
    const button = [...view.doc.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(language === "en" ? "Get a code" : "코드 발급"),
    );
    assert.equal(button?.disabled, false);
  });
}
