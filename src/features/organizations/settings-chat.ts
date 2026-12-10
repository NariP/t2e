import { invoke } from "@tauri-apps/api/core";
import { library } from "../artifacts/client";
import { isPet } from "../desktop-addons/bundles";
import { guide } from "../onboarding/bridge";
import { type Bot, query } from "../workspace/api";
import { changeHidden, visibleDirectory, visibleResource } from "./preferences";
import { loadPreferences, updatePreferences } from "./preferences-store";
import { scopedSetting, scopedSettingNames } from "./scoped-settings";
import {
  parseSettingCommand,
  preferenceNames,
  preferenceValue,
  setPreferenceValue,
  truth,
} from "./settings-catalog";
import { readDirectory } from "./store";

const localKeys = [
  "language",
  "jobs.stall-minutes",
  "sleep.during-work",
  "sleep.window",
  "remote.restore",
];
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const clock = (n: number) =>
  [Math.floor(n / 60), n % 60].map((i) => String(i).padStart(2, "0")).join(":");
type Sleep = { duringWork: boolean; window: { start: number; end: number } | null };
const approvedLookups = (items: Awaited<ReturnType<typeof library.list>>) =>
  items.filter(
    (a) =>
      a.origin &&
      a.bundle.manifest.kind === "addon" &&
      Object.values(a.bundle.files).some((f) => f.type === "inboxLookup"),
  );
async function localSetting(key: string, value?: string): Promise<string> {
  if (key === "language") {
    if (value !== undefined) {
      if (value !== "en" && value !== "ko") throw Error("Choose en or ko.");
      await guide.language(value);
      window.dispatchEvent(new CustomEvent("t2e:language", { detail: value }));
    }
    return (await guide.load()).language ?? "default";
  }
  if (key === "jobs.stall-minutes") {
    if (value !== undefined && (!/^\d+$/u.test(value) || Number(value) < 1 || Number(value) > 1440))
      throw Error("Choose 1–1440 minutes.");
    const r = await invoke<{ stallMinutes: number }>("jobs_control", {
      action: value === undefined ? { kind: "status" } : { kind: "stall", minutes: Number(value) },
    });
    return String(r.stallMinutes);
  }
  if (key === "remote.restore") {
    const r = await invoke<{ restoreOnLaunch: boolean }>("remote_control", {
      action:
        value === undefined
          ? { kind: "status" }
          : { kind: "restoreOnLaunch", enabled: truth(value) },
    });
    return String(r.restoreOnLaunch);
  }
  let { settings } = await invoke<{ settings: Sleep }>("sleep_settings");
  if (value !== undefined) {
    if (key === "sleep.during-work") settings = { ...settings, duringWork: truth(value) };
    else {
      const [start, end, ...rest] = value.split("-");
      if (/^(?:off|끄기)$/iu.test(value)) settings = { ...settings, window: null };
      else if (timePattern.test(start) && timePattern.test(end) && start !== end && !rest.length)
        settings = { ...settings, window: { start: minutes(start), end: minutes(end) } };
      else throw Error("Choose HH:MM-HH:MM or off.");
    }
    ({ settings } = await invoke<{ settings: Sleep }>("sleep_save", { settings }));
  }
  return key === "sleep.during-work"
    ? String(settings.duringWork)
    : settings.window
      ? `${clock(settings.window.start)}-${clock(settings.window.end)}`
      : "off";
}

export async function handleSettingsChat(
  message: string,
  org?: string | null,
): Promise<string | null> {
  const request = parseSettingCommand(message);
  if (!request) return null;
  const { key, value } = request;
  const ko = /^\/?설정/u.test(message.trim());
  const profile = ko ? "이 Mac의 프로필" : "This Mac profile";
  const show = (result: string, scope = profile) => `${key} = ${result} · ${scope}`;
  if (preferenceNames().includes(key)) {
    if (value === undefined) return show(preferenceValue(await loadPreferences(), key));
    const saved = await updatePreferences((p) => setPreferenceValue(p, key, value));
    return show(preferenceValue(saved, key));
  }
  if (localKeys.includes(key)) return show(await localSetting(key, value));
  const prefs = await loadPreferences();
  const directory = visibleDirectory(await readDirectory(), prefs.privacy);
  const requested = org === undefined ? directory.current : org;
  const orgRow = directory.organizations.find((o) => o.id === requested);
  if (key === "*" || key.startsWith("privacy.")) {
    const bots = (await query<Bot[]>({ kind: "bots" })).filter((b) =>
      visibleResource(prefs.privacy, b.org, b.id),
    );
    const fields = [
      ...directory.organizations.map((o) => ({
        key: `privacy.org.${o.id}`,
        id: o.id,
        name: o.name,
        field: "organizations" as const,
      })),
      ...bots.map((b) => ({
        key: `privacy.bot.${b.id}`,
        id: b.id,
        name: b.name,
        field: "bots" as const,
      })),
    ];
    if (key !== "*") {
      const item = fields.find((i) => i.key === key);
      if (!item)
        throw Error(
          ko
            ? "설정 목록에서 보이는 항목을 선택하세요."
            : "Choose a visible item from settings list.",
        );
      const updated =
        value === undefined
          ? prefs
          : await updatePreferences((s) => ({
              ...s,
              privacy: changeHidden(s.privacy, item.field, item.id, truth(value)),
            }));
      return show(String(updated.privacy[item.field].includes(item.id)));
    }
    const all = await library.list(orgRow ? { organization: orgRow.id } : null);
    const keys = [...preferenceNames(), ...localKeys, ...fields.map((f) => `${f.key} (${f.name})`)];
    if (all.some(isPet)) keys.push("addon.pet.window");
    if (orgRow)
      keys.push(
        ...scopedSettingNames(directory, orgRow.id, all),
        ...approvedLookups(all).map((a) => `addon.inquiries.${a.id} (${a.bundle.manifest.name})`),
      );
    return `${
      ko
        ? "설정 조회 <항목> · 설정 변경 <항목> <값>"
        : "settings get <key> · settings set <key> <value>"
    }\n${keys.join("\n")}`;
  }
  if (key === "addon.pet.window") {
    if (!(await library.list(null)).some(isPet)) throw Error("Install Desktop Pet first.");
    if (value !== undefined)
      return show(String(await invoke<boolean>("pet_set", { enabled: truth(value) })));
    return show(String((await invoke<{ enabled: boolean }>("pet_status")).enabled));
  }
  if (/^(?:addon|account|connector|inbox)\./u.test(key) && !orgRow)
    throw Error(ko ? "작업 조직을 선택하세요." : "Select a working organization.");
  if (orgRow) {
    const result = await scopedSetting(key, value, directory, orgRow.id);
    if (result !== null) return show(result, orgRow.name);
  }
  const inquiry = /^addon\.inquiries\.([a-zA-Z0-9-]+)$/u.exec(key);
  if (inquiry && orgRow) {
    const organization = orgRow.id;
    const addon = inquiry[1];
    if (!approvedLookups(await library.list({ organization })).some((a) => a.id === addon))
      throw Error("Choose an installed inquiry add-on.");
    const run = (request: Record<string, unknown>) =>
      invoke<{ source: string | null; lookup?: string; account?: string }>("inbox_automation", {
        request: { organization, addon, ...request },
      });
    if (value !== undefined) {
      if (value === "off") await run({ op: "disable" });
      else {
        const [on, source, lookup, account, ...rest] = value.split(/\s+/u);
        if (on !== "on" || !source || !lookup || !account || rest.length)
          throw Error("Choose off or on <source ID> <lookup connector ID> <account ID>.");
        await run({ op: "enable", source, lookup, account });
      }
    }
    const result = await run({ op: "status" });
    return show(
      result.source ? ["on", result.source, result.lookup, result.account].join(" ") : "off",
      orgRow.name,
    );
  }
  throw Error(
    ko
      ? "알 수 없는 설정이에요. ‘설정 목록’을 입력하세요."
      : "Unknown setting. Enter settings list.",
  );
}
