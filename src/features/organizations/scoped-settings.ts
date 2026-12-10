import { invoke } from "@tauri-apps/api/core";
import { library } from "../artifacts/client";
import { bindConnector, forgetBinding } from "./connector-policy";
import { type Directory, decideKey, rememberKey } from "./policy";
import { truth } from "./settings-catalog";
import { updateDirectory } from "./store";

export function scopedSettingNames(
  s: Directory,
  org: string,
  items: Awaited<ReturnType<typeof library.list>>,
) {
  return [
    "inbox.collection",
    "inbox.rules",
    ...new Set(
      s.accounts
        .filter((a) => !a.archived && !a.needsReconnect && a.scope.includes(org))
        .map((a) => `account.${a.service}.default`),
    ),
    ...items
      .filter(
        (a) =>
          a.bundle.manifest.kind === "connector" &&
          a.bundle.manifest.baseUrl?.startsWith("https://"),
      )
      .map((a) => `connector.${a.id}.account (${a.bundle.manifest.name})`),
  ];
}
export async function scopedSetting(
  key: string,
  value: string | undefined,
  initial: Directory,
  org: string,
): Promise<string | null> {
  let s = initial;
  if (key === "inbox.collection") {
    const r = await invoke<{ enabled: boolean }>(
      value === undefined ? "collector_status" : "collector_set",
      { organization: org, ...(value === undefined ? {} : { enabled: truth(value) }) },
    );
    return String(r.enabled);
  }
  if (key === "inbox.rules") {
    const run = <T>(kind: string, data: Record<string, unknown> = {}) =>
      invoke<T>("inbox_action", { request: { kind, organization: org, ...data } });
    if (value !== undefined) {
      const del = /^remove (\d+)$/u.exec(value);
      const add =
        /^add (subject|body|sender|place) (important|reply|normal|hide) (.{1,256})$/u.exec(value);
      if (del) await run("deleteRule", { id: Number(del[1]) });
      else if (add) await run("rule", { field: add[1], label: add[2], term: add[3] });
      else
        throw Error(
          "Choose add <subject/body/sender/place> <important/reply/normal/hide> <text> or remove <ID>.",
        );
      window.dispatchEvent(new CustomEvent("t2e:notice-change", { detail: org }));
    }
    const rules = await run<{ id: number; field: string; label: string; term: string }[]>("rules");
    return rules.map((r) => `#${r.id} ${r.field} ${r.label} ${r.term}`).join("\n") || "none";
  }
  const account = /^account\.(.+)\.default$/u.exec(key);
  if (account) {
    const service = account[1];
    if (
      !s.accounts.some(
        (a) => a.service === service && !a.archived && !a.needsReconnect && a.scope.includes(org),
      )
    )
      throw Error("No account for this service in the selected organization.");
    if (value !== undefined) {
      if (!s.accounts.some((a) => a.id === value && a.scope.includes(org)))
        throw Error("Choose an available account ID.");
      s = await updateDirectory((before) => rememberKey(before, org, service, value));
    }
    const choice = decideKey(s, org, service);
    return choice.kind === "ready"
      ? choice.id
      : choice.kind === "choose"
        ? choice.ids.join(" / ")
        : "none";
  }
  const connector = /^connector\.([0-9a-fA-F-]+)\.account$/u.exec(key);
  if (connector) {
    const item = await library.get(connector[1], { organization: org });
    if (item?.bundle.manifest.kind !== "connector" || !item.bundle.manifest.baseUrl)
      throw Error("Choose a connector in this organization.");
    const ref = { organization: org, connectorId: item.id, origin: item.bundle.manifest.baseUrl };
    if (value !== undefined) {
      const match = s.accounts.find(
        (a) => a.id === value && !a.archived && !a.needsReconnect && a.scope.includes(org),
      );
      if (value === "off") s = await updateDirectory((before) => forgetBinding(before, ref));
      else if (match)
        s = await updateDirectory((before) => bindConnector(before, ref, match.service, match.id));
      else throw Error("Choose a connected account ID permitted in this organization, or off.");
    }
    const b = s.connectorBindings?.find((v) => v.organization === org && v.connectorId === item.id);
    return b?.keyId ?? (b ? `service ${b.service}` : "off");
  }
  return null;
}
