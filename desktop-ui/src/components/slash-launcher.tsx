import { addonSlashCommands, useInstalledAddons } from "@/features/addons/model";
import {
  type EngineCommand,
  filterEngineCommands,
  resolveEngineCommand,
} from "@/lib/engine-commands";
import { signals } from "@/lib/signals";
import { type SlashCommand, filterSlash, matchSlash, slashRequest } from "@/lib/slash-commands";
import { useEngineCommands } from "@/lib/use-engine-commands";
import type { Session } from "@/lib/workspace";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { deferred } from "./deferred";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import { useWorkbench } from "./workbench";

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
}: {
  provider: string;
  projectId?: string;
  session?: Session;
  value: string;
  onChange: (v: string) => void;
  onNew: () => void;
  onModel: () => void;
  onAttach: () => void;
}) {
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
  if (typed !== value) {
    setTyped(value);
    setSelected(0);
    setDismissed(value === picked);
    setError("");
  }
  const searching = /^[/\$]/.test(value.trimStart());
  const installedAddons = useInstalledAddons().items;
  const addonCommands = useMemo(() => addonSlashCommands(installedAddons), [installedAddons]);
  const catalog = useEngineCommands(provider, projectId, searching);
  const engineCommands = useMemo(
    () => catalog.commands.filter((c) => !matchSlash(`/${c.name}`, addonCommands)),
    [catalog.commands, addonCommands],
  );
  const invocation = searching ? resolveEngineCommand(value, engineCommands) : null;
  const matches: (SlashCommand | EngineCommand)[] = searching
    ? [
        ...(value.trimStart().startsWith("$") ? [] : filterSlash(value, addonCommands)),
        ...filterEngineCommands(value, engineCommands),
      ]
    : [];
  const visible = searching && !dismissed && !invocation?.args;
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
    if (command.name === "remote-control") {
      setRemoteFor(session?.id ?? "");
      return;
    }
    if ("panel" in command) open(command.panel);
    else if ("page" in command) signals.navigate.send(command.page);
    else if (command.action === "new") onNew();
    else if (command.action === "model") onModel();
    else if (command.action === "attach") onAttach();
  }
  function execute(text: string) {
    if (/^지금\s*만드는\s*거\s*보여\s*줘[.!?]?$/u.test(text.trim())) {
      onChange("");
      open("create");
      return true;
    }
    if (
      /^(?:(?:새|신규|api|API|미니맥스|MiniMax|제미나이|Gemini|시댄스|Seedance)\s*)*(?:키|키를|키를 좀|키 좀)\s*(?:등록|추가|넣고|저장)/.test(
        text.trim(),
      ) &&
      text.length < 120
    ) {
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
          ? "설치된 스킬을 확인 중이에요. 잠시 후 다시 보내 주세요."
          : catalog.error || "일치하는 명령어나 스킬이 없어요. /help로 목록을 확인해 주세요.",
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
      const exact = matchSlash(value, addonCommands);
      if (exact) choose(exact);
      else if (matches[selected]) choose(matches[selected]);
      else execute(value);
      return true;
    }
    return false;
  }
  const menu = (
    <>
      {remoteFor !== null && remoteFor === (session?.id ?? "") && (
        <RemoteSessionCard key={remoteFor} session={session} onClose={() => setRemoteFor(null)} />
      )}
      {visible && (
        // biome-ignore lint/a11y/useSemanticElements: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다
        // biome-ignore lint/a11y/useFocusableInteractive: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다
        <div className="slash-menu" ref={list} id={id} role="listbox" aria-label="명령어 선택">
          {matches.map((c, i) => (
            <Item
              size="sm"
              key={"insert" in c ? `${c.kind ?? "skill"}:${c.insert}:${c.name}` : `slash:${c.name}`}
              id={`${id}-${i}`}
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다
              role="option"
              aria-selected={i === selected}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(c)}
            >
              <span>
                <strong>{"insert" in c ? c.insert.trim() : `/${c.name}`}</strong>
                <small>
                  {"insert" in c ? (c.kind === "command" ? "실행기 명령" : "스킬") : c.label}
                </small>
              </span>
              <span>
                {c.description.length > 180 ? `${c.description.slice(0, 180)}…` : c.description}
              </span>
            </Item>
          ))}
          {catalog.loading && <output>설치된 스킬 확인 중…</output>}
          {catalog.error && (
            <p role="alert">
              {catalog.error}{" "}
              <Button variant="outline" size="xs" type="button" onClick={catalog.retry}>
                다시 불러오기
              </Button>
            </p>
          )}
          {!matches.length && !catalog.loading && !catalog.error && (
            <p>일치하는 명령어나 스킬이 없어요. /help로 목록을 확인하세요.</p>
          )}
        </div>
      )}
      {error && (
        <p className="slash-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
  return {
    menu,
    onKeyDown,
    execute,
    prepare: (text: string) =>
      slashRequest(text) ?? resolveEngineCommand(text, engineCommands)?.text ?? text,
    inputProps: {
      "aria-controls": visible ? id : undefined,
      "aria-expanded": visible,
      "aria-autocomplete": "list" as const,
      "aria-activedescendant": visible && matches[selected] ? `${id}-${selected}` : undefined,
    },
  };
}
