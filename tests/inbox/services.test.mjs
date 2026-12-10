import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { serviceBundle } from "../../src/features/artifacts/author.ts";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, makeWorkspaceHost } from "../desktop/fixture-host.mjs";

async function register(t, backend, provider, target) {
  const bundle = serviceBundle(provider);
  const artifact = await backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: randomUUID(),
      context: { organization: "personal" },
      bundle,
    },
  });
  const org = "personal";
  const service = provider === "googleGmail" ? "google-gmail" : provider;
  const account = randomUUID();
  await backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: org,
      organizations: [{ id: org, name: "Personal", color: "#487b69" }],
      accounts: [{ id: account, owner: org, label: "Test account", scope: [org], service }],
      defaults: [],
      connectorBindings: [
        {
          connectorId: artifact.id,
          organization: org,
          origin: bundle.manifest.baseUrl,
          service,
          keyId: account,
        },
      ],
    },
  });
  const ui = mountDesktop(await buildDesktop(), backend);
  t.after(ui.close);
  await ui.click("Inbox");
  await ui.click("Manage sources");
  await ui.find(
    () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === artifact.id),
    "source installed",
  );
  await ui.field("Connector", artifact.id);
  await ui.field("Account", account);
  if (target) await ui.field("Channel, page or file ID", target);
  await ui.click("Register source");
  return { ui, org, account, bundle };
}
const services = [
  ["slack", "C123", "Channel review"],
  ["notion", "8288c24c-fb91-44bb-a637-c055110f74b5", "Page review"],
  ["figma", "DesignFile", "Design review"],
  ["googleGmail", "", "Fixture mail"],
];
for (const [provider, target, title] of services) {
  test(`inbox reads ${provider} through its bound account and declared service actions`, async (t) => {
    const backend = await makeWorkspaceHost(t);
    const { ui, org, account, bundle } = await register(t, backend, provider, target);
    if (provider === "slack") {
      const [src] = await backend.invoke("inbox_action", {
        request: { kind: "sources", organization: org },
      });
      await ui.click("Workspace");
      await ui.click("Create bot");
      await ui.field("Name", "Review bot");
      await ui.click("Save");
      await ui.click("Notification watches");
      await ui.find(
        () => [...ui.doc.querySelectorAll("option")].some((o) => o.value === src.id),
        "watched source",
      );
      await ui.field("Watched source", src.id);
      await ui.field("Sender contains", "U42");
      await ui.field("Subject contains", "Channel");
      await ui.click("Save watch");
      await ui.button("Remove watch");
      await ui.click("Inbox");
    }
    await ui.click(`Sync · ${bundle.manifest.name}`);
    await ui.find(
      () =>
        [...ui.doc.querySelectorAll('[data-slot="card-title"]')].some(
          (n) => n.textContent === title,
        ),
      "normalized service title",
    );
    if (provider !== "googleGmail") {
      await ui.click("Reply");
      await ui.field("Reply text", "Reviewed");
      await ui.click("Review reply");
      await ui.click("Confirm and send");
      await ui.find(
        () => ui.doc.body.textContent.includes("Reply status · sent"),
        "accepted service receipt",
      );
    } else {
      assert.ok(![...ui.doc.querySelectorAll("button")].some((b) => b.textContent === "Reply"));
    }
    if (provider === "slack") {
      await ui.click("Workspace");
      await ui.click("Review bot");
      await ui.click("Review with bot");
      await ui.find(
        () =>
          [...ui.doc.querySelectorAll("textarea")].some((e) => e.value.includes("Channel review")),
        "editable bot task draft",
      );
      assert.equal(backend.calls.filter((c) => c.command === "workspace_run").length, 0);
      await ui.click("Send");
      await ui.find(
        () =>
          [...ui.doc.querySelectorAll("article")].some((e) =>
            e.textContent.includes("Local runner response"),
          ),
        "bot results",
      );
      assert.equal(backend.calls.filter((c) => c.command === "workspace_run").length, 1);
    }
    if (provider === "googleGmail") {
      await ui.click("Manage sources");
      await ui.click("Enable background collection");
      await ui.button("Stop background collection");
      ui.close();
      const runner = buildFixtureBinary("workspace-fixture");
      const collect = (n) =>
        JSON.parse(
          execFileSync(runner, [backend.root, "--collect-fixture", String(n)], {
            encoding: "utf8",
          }),
        );
      assert.deepEqual(collect(900), { attempted: 1, failed: 0 });
      assert.deepEqual(collect(1079), { attempted: 0, failed: 0 });
      assert.deepEqual(collect(1080), { attempted: 1, failed: 0 });
      const next = mountDesktop(await buildDesktop(), backend);
      t.after(next.close);
      await next.click("Inbox");
      await next.click("Manage sources");
      await next.click("Stop background collection");
      await next.button("Enable background collection");
      assert.deepEqual(collect(1260), { attempted: 0, failed: 0 });
      const list = await backend.invoke("inbox_action", {
        request: {
          kind: "list",
          organization: org,
          search: "",
          unread: false,
          includeHidden: true,
          offset: 0,
        },
      });
      assert.equal(list.length, 1);
    }
    const calls = (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(calls.every((c) => c.account === account));
    assert.equal(
      calls.filter((c) => c.method === "POST").length,
      provider === "googleGmail" ? 0 : 1,
    );
  });
}

test("personal Slack searches preserve five notice types, group channel discussions and approve replies to the original thread", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const base = Math.floor(Date.now() / 1000) - 3600;
  const ts = (n) => `${String(base + n)}.123456`;
  function message(n, text, user = "U2", channel = "C1", thread = null) {
    return {
      ts: ts(n),
      text,
      user,
      channel: {
        id: channel,
        name: channel === "C1" ? "dev" : "direct",
        is_im: channel.startsWith("D"),
      },
      permalink: `https://example.slack.com/archives/${channel}/p${ts(n).replace(".", "")}${thread === null ? "" : `?thread_ts=${ts(thread)}&cid=${channel}`}`,
    };
  }
  const mention = message(10, "<@U1> can you approve?");
  const dm = message(11, "Direct message", "U3", "D1");
  const named = message(12, "민지님 please review");
  const own = message(1, "I joined this thread", "U1", "C1", 0);
  const thread = message(13, "Reply on my thread", "U4", "C1", 0);
  const chatter = [
    message(20, "The plan starts here"),
    message(21, "Latest channel update", "U5", "C1", 20),
  ];
  const channelKey = "in:<#C1> -from:me";
  const data = {
    "<@U1>": [mention],
    "to:me": [dm, mention],
    '"박민지님" -from:me': [],
    '"민지님" -from:me': [named],
    "from:me": [own, message(3, "DM sent by me", "U1", "D1")],
    [channelKey]: [mention, named, thread, ...chatter, own],
    reply: { channel: "C1", thread_ts: ts(0), text: "Reviewed" },
  };
  const fixture = join(backend.root, "slack-search.json");
  await writeFile(fixture, JSON.stringify(data));
  const { ui, account } = await register(t, backend, "slack", "");
  await ui.click("Sync · Slack");
  const title = () =>
    [...ui.doc.querySelectorAll('[data-slot="card-title"]')].map((n) => n.textContent);
  await ui.find(
    () => title().includes("Reply on my thread"),
    "my participating thread from channel search",
  );
  assert.ok(title().includes("Direct message"));
  assert.ok(title().includes("민지님 please review"));
  assert.ok(title().includes("<@U1> can you approve?"));
  assert.equal(title().filter((s) => s.includes("Latest channel update")).length, 1);
  assert.equal(title().filter((s) => s.includes("The plan starts here")).length, 1);
  await ui.click("Workspace");
  await ui.find(
    () =>
      ui.doc.body.textContent.includes("Needs reply · 1") &&
      ui.doc.body.textContent.includes("Important · 3") &&
      ui.doc.body.textContent.includes("For information · 1"),
    "Today unread buckets",
  );
  await ui.click("Inbox");
  await ui.field("Search notifications", "Reply on my thread");
  await ui.find(() => !title().includes("Direct message"), "filter results");
  await ui.click("Reply");
  await ui.field("Reply text", "Reviewed");
  await ui.click("Review reply");
  await ui.button("Confirm and send");
  await ui.click("Cancel");
  const calls = async () =>
    (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
  assert.ok(!(await calls()).some((c) => c.url.includes("chat.postMessage")));
  await ui.click("Reply");
  await ui.field("Reply text", "Reviewed");
  await ui.click("Review reply");
  await ui.click("Confirm and send");
  await ui.find(
    () => ui.doc.body.textContent.includes("Reply status · sent"),
    "reply to originating channel and root ts",
  );
  data[channelKey].push(message(22, "New channel update", "U4", "C1", 20));
  await writeFile(fixture, JSON.stringify(data));
  await ui.field("Search notifications", "");
  await ui.click("Sync · Slack");
  await ui.find(
    () => title().some((s) => s.includes("New channel update")),
    "updated existing discussion",
  );
  const list = await backend.invoke("inbox_action", {
    request: {
      kind: "list",
      organization: "personal",
      unread: false,
      includeHidden: true,
      search: "",
      offset: 0,
    },
  });
  assert.equal(list.length, 5);
  data[channelKey] = null;
  data["<@U1>"].push(message(30, "<@U1> new request?"));
  await writeFile(fixture, JSON.stringify(data));
  await ui.click("Sync · Slack");
  await ui.find(
    () =>
      title().includes("<@U1> new request?") &&
      ui.doc.body.textContent.includes("Some Slack searches were unavailable"),
    "partial search still imports direct contacts and explains missing channel history",
  );
  assert.ok(
    (await calls()).every((c) => c.account === account && !c.url.includes("conversations.replies")),
  );
});
