import { ErrorLine } from "@/components/ui/error-line";
import { addonSlashCommands, useInstalledAddons } from "@/features/addons/model";
import { type Text, useText } from "@/features/organizations/language";
import { type PeerMentionRow, matchMentionTargets, peerLabels } from "@/lib/bot-mentions";
import { mentionOf, useMentionBots, useMentionNames } from "@/lib/bots";
import { asksForCreationStatus } from "@/lib/creation-status";
import { cachedSkills } from "@/lib/engine-command-cache";
import {
  type EngineCommand,
  filterEngineCommands,
  resolveEngineCommand,
} from "@/lib/engine-commands";
import { findTrigger, rankByName, replaceTrigger } from "@/lib/inline-trigger";
import { signals } from "@/lib/signals";
import { tagRanges } from "@/lib/skill-tags";
import {
  type ListedSlash,
  type SlashCommand,
  asksForKey,
  filterSlash,
  matchSlash,
  slashRequest,
} from "@/lib/slash-commands";
import { useEngineCommands } from "@/lib/use-engine-commands";
import type { Session } from "@/lib/workspace";
import { type KeyboardEvent, type SyntheticEvent, useId, useMemo, useRef, useState } from "react";
import { deferred } from "./deferred";
import { InlineMenu, type InlineMenuItem } from "./inline-menu";
import { Button } from "./ui/button";
import { useWorkbench } from "./workbench";

type Command = ListedSlash | EngineCommand;
type Entry = { item: InlineMenuItem; pick: () => void };
type Group = "skill" | "command" | "screen" | "action";
const GROUPS: Group[] = ["skill", "command", "screen", "action"];
const groupLabels = (t: Text): Record<Group, string> => ({
  skill: t("Skills", "스킬"),
  command: t("Runner commands", "실행기 명령"),
  screen: t("Screens", "화면"),
  action: t("Actions", "동작"),
});
function groupOf(c: Command): Group {
  if ("insert" in c) return c.kind === "command" ? "command" : "skill";
  return "panel" in c || "page" in c ? "screen" : "action";
}
function describe(t: Text, c: Command, group: Group): InlineMenuItem {
  const label = groupLabels(t)[group];
  if ("insert" in c) {
    const name = c.insert.trim();
    return {
      key: `${group}:${name}:${c.name}`,
      group: label,
      name,
      kind: label,
      description: c.description,
    };
  }
  return {
    key: `slash:${c.name}`,
    group: label,
    name: `/${c.name}`,
    kind: c.label,
    description: c.description,
  };
}
function arrange(t: Text, commands: Command[], query: string) {
  const ranked = rankByName(
    commands.map((command) => {
      const group = groupOf(command);
      return { command, group, item: describe(t, command, group) };
    }),
    query,
    (row) => row.item.name,
  );
  return GROUPS.flatMap((group) => ranked.filter((row) => row.group === group));
}
const isInlineCommand = (c: Command) =>
  "insert" in c
    ? c.kind !== "command"
    : "panel" in c || "page" in c || ("action" in c && c.action !== "help");

const RemoteSessionCard = deferred<
  React.ComponentProps<typeof import("./remote-session-card")["RemoteSessionCard"]>
>(() => import("./remote-session-card").then((m) => ({ default: m.RemoteSessionCard })));

export function useSlashLauncher({
  value,
  onChange,
  onNew,
  onModel,
  onAttach,
  session,
  provider,
  projectId,
  mention,
}: {
  provider: string;
  projectId?: string;
  mention?: { peers?: PeerMentionRow[]; org?: string; projectId?: string; disabled?: boolean };
  session?: Pick<Session, "id" | "projectId" | "title">;
  value: string;
  onChange: (v: string) => void;
  onNew: () => void;
  onModel: () => void;
  onAttach: () => void;
}) {
  const t = useText();
  const { open } = useWorkbench();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState("");
  const [remoteFor, setRemoteFor] = useState<string | null>(null);
  const sessionId = session?.id;
  const [remoteSession, setRemoteSession] = useState(sessionId);
  if (remoteSession !== sessionId) {
    setRemoteSession(sessionId);
    setRemoteFor(null);
  }
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  function resetInput(text: string, caret: number) {
    setPosition(caret === text.length ? null : caret);
    setTyped(text);
    setSelected(0);
    setDismissed(text === picked);
    setError("");
  }
  if (typed !== value) resetInput(value, value.length);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const caret = position ?? value.length;
  const searching = /^[/$]/.test(value.trimStart());
  const chars = mention ? "/$@" : "/$";
  const hasTrigger = !searching && /[/$@]/u.test(value);
  const trigger = hasTrigger ? findTrigger(value, caret, chars) : null;
  const midSlash = !!trigger && trigger.char !== "@" && !trigger.leading;
  const installedAddons = useInstalledAddons().items;
  const addonCommands = useMemo(() => addonSlashCommands(installedAddons), [installedAddons]);
  const catalog = useEngineCommands(provider, projectId, searching || midSlash);
  const engineCommands = useMemo(
    () => catalog.commands.filter((c) => !matchSlash(`/${c.name}`, addonCommands)),
    [catalog.commands, addonCommands],
  );
  const invocation = searching ? resolveEngineCommand(value, engineCommands) : null;
  const bots = useMentionBots(trigger?.char === "@" && !dismissed && !mention?.disabled);
  const tags = useMentionNames(value.includes("@") && !!mention && !mention.disabled);

  function replace(insert: string) {
    if (!trigger) return;
    const next = replaceTrigger(value, trigger, insert);
    setPicked(next.text);
    onChange(next.text);
    setDismissed(true);
    setError("");
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }
  function entries(): Entry[] {
    const word = trigger ? trigger.char + trigger.query : value;
    const found = (allowSlash: boolean) => [
      ...(allowSlash ? filterSlash(word, t, addonCommands) : []),
      ...filterEngineCommands(word, engineCommands),
    ];
    if (searching)
      return arrange(t, found(!value.trimStart().startsWith("$")), value.trim().slice(1)).map(
        ({ command, item }) => ({ item, pick: () => choose(command) }),
      );
    if (trigger && midSlash)
      return arrange(t, found(trigger.char === "/").filter(isInlineCommand), trigger.query).map(
        ({ command, item }) => ({
          item,
          pick: () => {
            replace("insert" in command ? command.insert.trim() : "");
            if (!("insert" in command)) run(command);
          },
        }),
      );
    if (trigger?.char !== "@") return [];
    const targets = matchMentionTargets(bots, mention?.peers ?? [], value.slice(0, caret), mention);
    return [
      ...targets.bots.map((bot) => ({
        item: {
          key: `bot:${bot.id}`,
          group: t("Bots", "봇"),
          name: mentionOf(bot.name),
          kind: t("Bot", "봇"),
          description: (bot.responsibility.split("\n")[0] ?? "").slice(0, 120),
        },
        pick: () => replace(mentionOf(bot.name)),
      })),
      ...targets.peers.map((peer) => ({
        item: {
          key: `peer:${peer.id}`,
          ...peerLabels(t),
          name: peer.displayName || peer.name,
          description: peer.description || mentionOf(peer.name),
        },
        pick: () => replace(mentionOf(peer.name)),
      })),
    ];
  }
  const canOpen = !dismissed && ((searching && !invocation?.args) || !!trigger);
  const matches = canOpen ? entries() : [];
  const visible = canOpen && (searching || matches.length > 0);
  function run(command: SlashCommand) {
    if (command.name === "remote-control") setRemoteFor(session?.id ?? "");
    else if ("panel" in command) open(command.panel);
    else if ("page" in command) signals.navigate.send(command.page);
    else if (!("action" in command)) return;
    else if (command.action === "new") onNew();
    else if (command.action === "model") onModel();
    else if (command.action === "attach") onAttach();
  }
  function choose(command: SlashCommand | EngineCommand) {
    if ("insert" in command) {
      setPicked(command.insert);
      onChange(command.insert);
      setDismissed(true);
      setError("");
      return;
    }
    if ("prompt" in command) {
      setPicked(`/${command.name}`);
      onChange(`/${command.name}`);
      setDismissed(true);
      setError("");
      return;
    }
    if ("action" in command && command.action === "help") {
      onChange("/");
      setDismissed(false);
      return;
    }
    onChange("");
    setDismissed(true);
    setError("");
    run(command);
  }
  function execute(text: string) {
    if (asksForCreationStatus(text)) {
      onChange("");
      open("create");
      return true;
    }
    if (asksForKey(text)) {
      onChange("");
      open("vault-add");
      return true;
    }
    if (!/^[/\$]/.test(text.trimStart())) return false;
    if (slashRequest(text) || resolveEngineCommand(text, engineCommands)) return false;
    const command = matchSlash(text, addonCommands);
    if (command) choose(command);
    else {
      setDismissed(false);
      setError(
        catalog.loading
          ? t(
              "Checking installed skills. Send it again in a moment.",
              "설치된 스킬을 확인 중이에요. 잠시 후 다시 보내 주세요.",
            )
          : catalog.error ||
              t(
                "No matching command or skill. Check the list with /help.",
                "일치하는 명령어나 스킬이 없어요. /help로 목록을 확인해 주세요.",
              ),
      );
    }
    return true;
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return false;
    if (visible && e.key === "Escape") {
      e.preventDefault();
      setDismissed(true);
      return true;
    }
    if (visible && ["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      setSelected((i) =>
        matches.length
          ? (i + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length
          : 0,
      );
      requestAnimationFrame(() => {
        list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
      });
      return true;
    }
    if (visible && e.key === "Enter" && !e.shiftKey && slashRequest(value)) return false;
    if (visible && ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab")) {
      e.preventDefault();
      const exact = searching && matchSlash(value, addonCommands);
      if (exact) choose(exact);
      else if (matches[selected]) matches[selected].pick();
      else execute(value);
      return true;
    }
    return false;
  }
  function triggerKey(token: ReturnType<typeof findTrigger>) {
    return token ? `${token.char}:${token.start}:${token.query}` : "";
  }
  function track(e: SyntheticEvent<HTMLTextAreaElement>) {
    box.current = e.currentTarget;
    if (!hasTrigger) return;
    const next = e.currentTarget.selectionStart;
    if (next === caret) return;
    const token = findTrigger(value, next, chars);
    if (triggerKey(token) !== triggerKey(trigger)) setPosition(next);
  }
  const menu =
    remoteFor === null && !visible && !error ? null : (
      <>
        {remoteFor !== null && remoteFor === (session?.id ?? "") && (
          <RemoteSessionCard key={remoteFor} session={session} onClose={() => setRemoteFor(null)} />
        )}
        {visible && (
          <InlineMenu
            id={id}
            ref={list}
            label={
              trigger?.char === "@"
                ? t("Call a bot", "봇 부르기")
                : t("Choose a command", "명령어 선택")
            }
            items={matches.map((entry) => entry.item)}
            selected={selected}
            onPick={(index) => matches[index]?.pick()}
          >
            {searching && catalog.loading && (
              <output>{t("Checking installed skills…", "설치된 스킬 확인 중…")}</output>
            )}
            {searching && catalog.error && (
              <ErrorLine>
                {catalog.error}{" "}
                <Button variant="outline" size="xs" type="button" onClick={catalog.retry}>
                  {t("Load again", "다시 불러오기")}
                </Button>
              </ErrorLine>
            )}
            {!matches.length && !catalog.loading && !catalog.error && (
              <p>
                {t(
                  "No matching command or skill. Check the list with /help.",
                  "일치하는 명령어나 스킬이 없어요. /help로 목록을 확인하세요.",
                )}
              </p>
            )}
          </InlineMenu>
        )}
        <ErrorLine>{error}</ErrorLine>
      </>
    );
  const names = useMemo(
    () =>
      mention && !mention.disabled
        ? [...tags, ...(mention.peers ?? []).map((row) => mentionOf(row.name))]
        : [],
    [tags, mention],
  );
  return {
    menu,
    changeInput: (text: string, caret: number) => {
      resetInput(text, caret);
      onChange(text);
    },
    onKeyDown,
    execute,
    prepare: (text: string) =>
      slashRequest(text) ?? resolveEngineCommand(text, engineCommands)?.text ?? text,
    tags: tagRanges(value, cachedSkills(provider), names),
    inputProps: {
      onFocus: track,
      onClick: track,
      onKeyUp: (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key))
          track(e);
      },
      "aria-controls": visible ? id : undefined,
      "aria-expanded": visible,
      "aria-autocomplete": "list" as const,
      "aria-activedescendant": visible && matches[selected] ? `${id}-${selected}` : undefined,
    },
  };
}
