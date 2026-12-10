import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent } from "../../components/ui/card";
import { attempt } from "../../lib/attempt";
import { nativeAppChat } from "../native-controls/chat";
import { chooseConnectorKey, selectConnectorKey } from "../organizations/connector-keys";
import { visibleDirectory } from "../organizations/preferences";
import { loadPreferences } from "../organizations/preferences-store";
import { readDirectory } from "../organizations/store";
import { ArtifactPreview } from "./Preview";
import {
  type Artifact,
  type ArtifactContext,
  type Bundle,
  calendarWindow,
  matchingArtifacts,
  matchingReadActions,
  parseArtifactMessage,
} from "./author";
import { library } from "./client";
import { reportRequest } from "./report";
import { scheduleArtifact } from "./schedule";
import { reviewScript } from "./script";

export type ArtifactReply = {
  text: string;
  bundle?: Bundle;
  label?: string;
  run?: () => Promise<string>;
  keys?: { id: string; label: string }[];
  chooseKey?: (id: string) => Promise<ArtifactReply>;
  choices?: Artifact[];
  choose?: (item: Artifact) => Promise<ArtifactReply>;
};

async function fromSelection(
  item: Artifact,
  action: "open" | "export" | "copy" | "edit" | "list" | "schedule" | "run",
  change: string | undefined,
  context: ArtifactContext | null,
  runWorkflow?: (text: string) => Promise<void>,
): Promise<ArtifactReply> {
  if (action === "list" || action === "schedule") {
    if (!context || !["workflow", "script"].includes(item.bundle.manifest.kind))
      return { text: item.bundle.manifest.name, bundle: item.bundle };
    return {
      text: `${item.bundle.manifest.name} · ${item.owner} · ${item.origin ?? "Studio"}`,
      label: "Schedule this artifact",
      run: async () => {
        await library.get(item.id, context);
        scheduleArtifact(item, context);
        return "Opened routine settings.";
      },
    };
  }
  if (action === "run") {
    if (!context) return { text: "Choose an organization to run this workflow." };
    if (item.bundle.manifest.calls?.length)
      return reviewScript(item, context, change ? JSON.parse(change) : {});
    if (item.bundle.manifest.kind !== "workflow" || !runWorkflow)
      return { text: "Choose a workflow to run in this conversation." };
    const describe = (a: Artifact) =>
      JSON.stringify({
        name: a.bundle.manifest.name,
        steps: a.bundle.manifest.steps,
        scope: context,
      });
    return {
      text: describe(item),
      label: "Run workflow",
      run: async () => {
        const current = await library.get(item.id, context);
        if (current.revision !== item.revision)
          throw Error("The workflow changed. Review it again.");
        await runWorkflow(describe(current));
        return `Ran ${current.bundle.manifest.name}.`;
      },
    };
  }
  if (action === "open") return { text: item.bundle.manifest.name, bundle: item.bundle };
  if (action === "export") return { text: await library.export(item.id, context) };
  if (action === "copy") {
    const id = crypto.randomUUID();
    return {
      text: `Copy ${item.bundle.manifest.name} into the studio?`,
      label: "Save copy",
      run: async () =>
        `Created ${(await library.copy(item.id, id, context)).bundle.manifest.name}.`,
    };
  }
  if (!change) return { text: "Add the revised steps or new name after |." };
  const changed = structuredClone(item.bundle);
  if (changed.manifest.steps)
    changed.manifest.steps = change
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
  else if (changed.manifest.headers?.length) changed.manifest.headers[0].title = change;
  else changed.manifest.name = change;
  await library.preview(changed);
  return {
    text: "Review your changes.",
    bundle: changed,
    label: "Save revision",
    run: async () => `Saved revision ${(await library.edit(item, changed, context)).revision}.`,
  };
}

export type ConnectorPolicy = {
  runWorkflow?: (text: string) => Promise<void>;
  botAsk?: string[];
  threadId?: string;
  mode: "allow" | "risky" | "ask";
};
export async function actionReply(
  item: Artifact,
  actionId: string,
  body: unknown,
  context: ArtifactContext | null,
  policy: ConnectorPolicy,
): Promise<ArtifactReply> {
  const m = item.bundle.manifest;
  const action = m.actions?.find((a) => a.id === actionId);
  if (!action || !m.baseUrl) return { text: "This connector does not provide that action." };
  if (!context) return { text: "Choose an organization before running this connector." };
  const origin = new URL(m.baseUrl).origin;
  const choice = await selectConnectorKey(item.id, context.organization, origin, m.requiresAuth);
  if (choice.kind === "unbound")
    return { text: "Connect an account to this endpoint in the artifact library." };
  if (choice.kind === "unavailable")
    return { text: "The account is no longer available for this organization and endpoint." };
  if (choice.kind === "choose") {
    const directory = await readDirectory();
    return {
      text: "Choose an account for this service.",
      keys: directory.accounts
        .filter((a) => choice.ids.includes(a.id))
        .map((a) => ({ id: a.id, label: `${a.label} · ${a.id.slice(0, 8)}` })),
      chooseKey: async (id) => {
        await chooseConnectorKey(item.id, context.organization, origin, id);
        return actionReply(item, actionId, body, context, policy);
      },
    };
  }
  const call = {
    id: item.id,
    revision: item.revision,
    action: actionId,
    requestId: crypto.randomUUID(),
    threadId: policy.threadId,
    context,
    mode: policy.mode,
    account: choice.kind === "ready" ? choice.id : null,
    body,
  };
  const execute = async (confirmed: boolean) => {
    const response = await invoke("run_artifact_action", { call: { ...call, confirmed } });
    return JSON.stringify(response, null, 2);
  };
  const remembered =
    policy.botAsk?.includes("send") &&
    actionId === "reply" &&
    action.operation === "create" &&
    ["slack", "notion", "figma", "googleGmail"].includes(m.provider ?? "");
  const needsApproval =
    policy.mode === "ask" ||
    (policy.mode === "risky" && action.operation !== "read" && !remembered);
  if (!needsApproval) return { text: await execute(false) };
  const endpoint = new URL(action.path, m.baseUrl).href;
  return {
    text: `${action.title} · ${action.operation} · ${endpoint}${body === undefined ? "" : `\n${JSON.stringify(body, null, 2)}`}`,
    label: "Approve action",
    run: () => execute(true),
  };
}

export async function handleArtifactChat(
  message: string,
  context: ArtifactContext | null,
  policy: ConnectorPolicy = { mode: "risky" },
): Promise<ArtifactReply | null> {
  const report = await reportRequest(message, policy.threadId);
  if (report) return report;
  const cmd = parseArtifactMessage(message);
  if (!cmd) return nativeAppChat(message);
  if (cmd.type === "error") return { text: cmd.reason };
  if (cmd.type === "block") {
    const rows = matchingArtifacts(
      (await library.list(null)).filter((a) => a.origin && a.bundle.manifest.kind === "addon"),
      cmd.name,
      undefined,
    );
    const render = async (item: Artifact): Promise<ArtifactReply> =>
      item.bundle.manifest.panels?.some((p) => p.id === cmd.panel)
        ? {
            text: ["```t2e-addon", JSON.stringify({ id: item.id, panel: cmd.panel }), "```"].join(
              "\n",
            ),
          }
        : { text: "This add-on has no such registered view." };
    if (!rows.length) return { text: "Install the add-on to open its view." };
    if (rows.length === 1) return render(rows[0]);
    return { text: "Choose the installed add-on.", choices: rows, choose: render };
  }
  if (cmd.type === "invoke" && !context) {
    const destinations = async () => {
      const [directory, prefs] = await Promise.all([readDirectory(), loadPreferences()]);
      return visibleDirectory(directory, prefs.privacy).organizations;
    };
    return {
      text: "Choose the organization to use for this connector.",
      keys: (await destinations()).map((org) => ({ id: org.id, label: org.name })),
      chooseKey: async (id) => {
        if (!(await destinations()).some((org) => org.id === id))
          return { text: "That organization is no longer available." };
        return (
          (await handleArtifactChat(message, { organization: id }, policy)) ?? {
            text: "This connector action is unavailable.",
          }
        );
      },
    };
  }
  if (cmd.type === "draft") {
    const bundle = await library.preview(cmd.bundle);
    if (!context && bundle.manifest.kind !== "addon")
      return { text: "Choose the organization for this artifact." };
    const id = crypto.randomUUID();
    const label = bundle.manifest.kind === "connector" ? "Register connector" : "Save in studio";
    return {
      text: "Review the proposed definition.",
      bundle,
      label,
      run: async () => `Saved ${(await library.create(bundle, context, id)).bundle.manifest.name}.`,
    };
  }
  if (cmd.type === "read") {
    if (!context) return null;
    const candidates = matchingReadActions(
      await library.list(context),
      cmd.subject,
      context.organization,
    );
    if (!candidates.length) return null;
    const select = (candidate: (typeof candidates)[number]) =>
      actionReply(candidate.item, candidate.action.id, undefined, context, policy);
    if (candidates.length === 1) return select(candidates[0]);
    return {
      text: "Choose the connector action.",
      keys: candidates.map(({ item, action }) => ({
        id: `${item.id}/${action.id}`,
        label: `${item.bundle.manifest.name} · ${action.title} · ${item.origin ?? "Studio"}`,
      })),
      chooseKey: async (id) => {
        const candidate = candidates.find(({ item, action }) => id === `${item.id}/${action.id}`);
        return candidate ? select(candidate) : { text: "This action is unavailable." };
      },
    };
  }
  if (cmd.type === "calendarToday" || cmd.type === "calendar") {
    if (!context) return { text: "Choose the organization for this calendar." };
    const calendars = (await library.list(context)).filter(
      (a) => a.bundle.manifest.provider === "googleCalendar",
    );
    if (!calendars.length) return { text: "Connect Google Calendar to view today’s events." };
    const select = (a: Artifact) =>
      actionReply(
        a,
        cmd.type === "calendar" ? cmd.action : "today",
        cmd.type === "calendar" ? cmd.body : calendarWindow(),
        context,
        policy,
      );
    if (calendars.length === 1) return select(calendars[0]);
    return { text: "Choose the calendar connection.", choices: calendars, choose: select };
  }
  if (cmd.type === "runScript") {
    if (!context) return { text: "Choose an organization for this script." };
    const scripts = matchingArtifacts(
      (await library.list(context)).filter((a) => a.bundle.manifest.kind === "script"),
      cmd.name,
      context.organization,
    );
    const select = (s: Artifact) => reviewScript(s, context, cmd.inputs);
    if (!scripts.length) return { text: "No matching script is available here." };
    return scripts.length === 1
      ? select(scripts[0])
      : { text: "Choose the script and source.", choices: scripts, choose: select };
  }
  const items = matchingArtifacts(
    await library.list(context),
    cmd.name,
    context?.organization,
    cmd.type === "search" && cmd.action === "list",
  );
  if (!items.length) return { text: "No matching artifact is available here." };
  const select = (item: Artifact) =>
    cmd.type === "invoke"
      ? actionReply(item, cmd.actionId, cmd.body, context, policy)
      : fromSelection(item, cmd.action, cmd.revision, context, policy.runWorkflow);
  if (items.length > 1)
    return { text: "Choose the artifact and source.", choices: items, choose: select };
  return select(items[0]);
}

export function ArtifactReplyCard({
  reply,
  onResult,
}: { reply: ArtifactReply; onResult?: (text: string) => void }) {
  const [current, setCurrent] = useState(reply);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function execute(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await action();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  function finish(text: string) {
    setDone(text);
    onResult?.(text);
  }
  if (done) return <output>{done}</output>;
  return (
    <Card>
      <CardContent>
        <p>{current.text}</p>
        {current.bundle && <ArtifactPreview bundle={current.bundle} />}
        {current.keys?.map((key) => (
          <Button
            key={key.id}
            disabled={busy}
            onClick={() =>
              void execute(async () => {
                if (current.chooseKey) setCurrent(await current.chooseKey(key.id));
              })
            }
          >
            {key.label}
          </Button>
        ))}
        {current.choices?.map((item) => (
          <Button
            key={item.id}
            disabled={busy}
            onClick={() =>
              void execute(async () => {
                if (current.choose) setCurrent(await current.choose(item));
              })
            }
          >
            {item.bundle.manifest.name} · {item.origin ?? "Studio"} · {item.owner ?? "All"}
          </Button>
        ))}
        {current.run && (
          <Button
            disabled={busy}
            onClick={() =>
              void execute(async () => {
                if (current.run) finish(await current.run());
              })
            }
          >
            {current.label}
          </Button>
        )}
        {(current.run || current.choices || current.keys) && (
          <Button variant="ghost" disabled={busy} onClick={() => finish("Closed.")}>
            Close
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
