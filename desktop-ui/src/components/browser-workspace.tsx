import { ErrorLine } from "@/components/ui/error-line";
import { ChromeImport } from "@/features/browser/ChromeImport";
import { publishBrowserTabs } from "@/features/browser/open-tabs";
import { useText } from "@/features/organizations/language";
import { attempt, attemptSync } from "@/lib/attempt";
import {
  type BrowserLoginState,
  browserLoginOptions,
  browserTags,
} from "@/lib/browser-login-options";
import { displayLanguage, errorMessage, ignoreOptional, optionalRead } from "@/lib/error-text";
import { onKeptDrop, useKept } from "@/lib/kept-state";
import { tagLabel } from "@/lib/orgs";
import { currentText, textError } from "@/lib/translation";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { call, nativeWorkspace } from "@/lib/workspace";
import { listen } from "@tauri-apps/api/event";
import { ArrowUpRight, Download, Globe, KeyRound, Plus, UserRoundPen, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { BrowserAutofill } from "./browser-autofill";
import { BrowserExtensionPanel } from "./browser-extension-panel";
import { BrowserPageButtons } from "./browser-page-buttons";
import { BrowserSavedLogin } from "./browser-saved-login";
import { browserWords } from "./browser-words";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Pressable } from "./ui/rows";
import { Select } from "./ui/select";
import "@/browser.css";

type BrowserTab = { id: string; url: string; title: string; sound?: boolean };
export type BrowserSeed = {
  autofill?: boolean;
  id?: string;
  org: string;
  url: string;
  nonce: number;
};
type Update = { org: string; id: string; url?: string; title?: string; sound?: boolean };
type Popup = { org: string; url: string };
const newTab = (text = currentText()) => text("New tab", "새 탭");
const blank = (): BrowserTab => ({ id: crypto.randomUUID(), url: "", title: newTab() });
let visibleOwner: symbol | null = null;
const setVisibleOwner = (next: symbol | null) => {
  visibleOwner = next;
};
let queue: Promise<unknown> = Promise.resolve();
function command(args: Record<string, unknown>, current: () => boolean = () => true) {
  const result = optionalRead(queue).then(() =>
    current() ? call("browser_action", args) : undefined,
  );
  queue = result;
  return result;
}
onKeptDrop<Record<string, BrowserTab[]>>("browser-tabs", (spaces) => {
  for (const space of Object.keys(spaces)) publishBrowserTabs(space, null);
  if (nativeWorkspace)
    for (const [space, tabs] of Object.entries(spaces))
      for (const tab of tabs)
        if (tab.url) ignoreOptional(command({ action: "close", org: space, tab: tab.id }));
});
function address(value: string) {
  const trimmed = value.trim();
  const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw textError((t) =>
      t("Enter an http or https web address.", "http 또는 https 웹 주소를 입력해 주세요."),
    );
  return url.href;
}

export function BrowserWorkspace({
  org,
  active,
  suspended,
  seed,
  onSelection,
  onAccountTagChange,
  background = false,
}: {
  onAccountTagChange?: (org: string) => void;
  background?: boolean;
  org: string;
  active: boolean;
  suspended: boolean;
  seed: BrowserSeed | null;
  onSelection?: (tab: { id: string; url: string }) => void;
}) {
  const t = useText();
  const connectors = useConnectorCatalog();
  const words = browserWords(t);
  const [login, setLogin] = useState<BrowserLoginState>({ selected: org, spaces: [] });
  const [catalog, setCatalog] = useState<ReturnType<typeof browserLoginOptions>>([]);
  const [loginEpoch, setLoginEpoch] = useState(0);
  const [loginMenuOpen, setLoginMenuOpen] = useState(false);
  const [changingLogin, setChangingLogin] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [savedLoginOpen, setSavedLoginOpen] = useState(false);
  const formSeed = useRef(0);
  const [importOpen, setImportOpen] = useState(false);
  const allAccounts = !!onAccountTagChange;
  const [spaces, setSpaces] = useKept<Record<string, BrowserTab[]>>("browser-tabs", {});
  const [selection, setSelection] = useKept<Record<string, string>>("browser-selected", {});
  useEffect(() => {
    if (org !== "all") setSpaces((old) => (old[org] ? old : { ...old, [org]: [blank()] }));
  }, [org, setSpaces]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    if (active && nativeWorkspace && browserTags.some((tag) => tag === org)) {
      const tags = allAccounts ? [...browserTags] : [org];
      void Promise.all(
        tags.map(async (tag) => ({
          org: tag,
          ...(await call("browser_login_spaces", { org: tag })),
        })),
      )
        .then((groups) => {
          if (!live) return;
          const current = groups.find((group) => group.org === org);
          if (current) setLogin(current);
          setCatalog(
            allAccounts
              ? browserLoginOptions(groups, t)
              : (groups[0]?.spaces ?? []).map((space) => ({
                  value: space.id,
                  label:
                    space.id === org ? browserWords(t).defaultLogin(tagLabel(org)) : space.label,
                  org,
                })),
          );
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, browserWords(t).loadFailed));
        });
    }
    return () => {
      live = false;
    };
  }, [org, active, allAccounts, t]);
  const host = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const owner = useRef(Symbol("browser"));
  const tabs = spaces[org] || [];
  const selected = (tabs.find((tab) => tab.id === selection[org]) || tabs[0]) as
    | BrowserTab
    | undefined;
  const selectedId = selected?.id;
  const selectedUrl = selected?.url;
  const tabKey = `${org}\n${selectedId ?? ""}`;
  const [shownTab, setShownTab] = useState(tabKey);
  if (shownTab !== tabKey) {
    setShownTab(tabKey);
    setFormOpen(false);
    setSavedLoginOpen(false);
  }
  useEffect(() => {
    if (
      seed?.autofill &&
      seed.org === org &&
      seed.id === selected?.id &&
      formSeed.current !== seed.nonce
    ) {
      formSeed.current = seed.nonce;
      setFormOpen(true);
    }
  }, [seed, selected?.id, org]);
  useEffect(() => {
    if (selectedId !== undefined) onSelection?.({ id: selectedId, url: selectedUrl || "" });
  }, [selectedId, selectedUrl, onSelection]);
  useEffect(() => {
    if (org !== "all")
      publishBrowserTabs(org, {
        tabs: tabs.map((tab) => ({ id: tab.id, url: tab.url })),
        selected: selectedId,
      });
  }, [org, tabs, selectedId]);
  const openTab = (space: string, url = "", id?: string) => {
    const next = {
      ...blank(),
      ...(id ? { id } : {}),
      url,
      title: url ? new URL(url).hostname : newTab(t),
    };
    setSpaces((old) => ({
      ...old,
      [space]: [...(old[space] || []).filter((t) => t.url && t.id !== next.id), next],
    }));
    setSelection((old) => ({ ...old, [space]: next.id }));
  };
  const [lastSeed, setLastSeed] = useKept("browser-seed", 0);
  const openSeed = useEffectEvent((nextSeed: typeof seed, currentOrg: string) => {
    if (nextSeed && nextSeed.nonce !== lastSeed && nextSeed.org === currentOrg) {
      setLastSeed(nextSeed.nonce);
      openTab(nextSeed.org, nextSeed.url, nextSeed.id);
    }
  });
  useEffect(() => {
    openSeed(seed, org);
  }, [seed, org]);
  const addressKey = `${org}\n${selectedId ?? ""}\n${selectedUrl ?? ""}`;
  const [shownAddress, setShownAddress] = useState<string | null>(null);
  if (shownAddress !== addressKey) {
    setShownAddress(addressKey);
    setInput(selectedUrl || "");
    setError("");
  }
  const onUpdate = useEffectEvent((payload: Update) =>
    setSpaces((old) => ({
      ...old,
      [payload.org]: (old[payload.org] || []).map((tab) =>
        tab.id === payload.id
          ? {
              ...tab,
              ...(payload.url ? { url: payload.url } : {}),
              ...(payload.title ? { title: payload.title } : {}),
              ...(payload.sound !== undefined ? { sound: payload.sound } : {}),
            }
          : tab,
      ),
    })),
  );
  const onPopup = useEffectEvent((payload: Popup) => {
    if (visibleOwner === owner.current) openTab(payload.org, payload.url);
  });
  useEffect(() => {
    if (!nativeWorkspace) return;
    const subscriptions = [
      listen<{ org: string; tab: string; url: string }>("t2e:browser-address", ({ payload }) =>
        onUpdate({ org: payload.org, id: payload.tab, url: payload.url }),
      ),
      listen<Update>("t2e:browser-sound", ({ payload }) => onUpdate(payload)),
      listen<Update>("t2e:browser-title", ({ payload }) => onUpdate(payload)),
      listen<Popup>("t2e:browser-popup", ({ payload }) => onPopup(payload)),
    ];
    return () => {
      for (const p of subscriptions) void p.then((unlisten) => unlisten());
    };
  }, []);
  const hasUrl = Boolean(selected?.url);
  const urlNow = useEffectEvent(() => selected?.url);
  useEffect(() => {
    if (!nativeWorkspace) return;
    let live = true;
    const me = owner.current;
    const url = urlNow();
    if (active && !suspended) setVisibleOwner(me);
    let previous = "";
    const sync = () => {
      if (visibleOwner !== me) return;
      const rect = host.current?.getBoundingClientRect();
      const visible =
        active &&
        !suspended &&
        !importOpen &&
        !formOpen &&
        !savedLoginOpen &&
        !loginMenuOpen &&
        !changingLogin &&
        hasUrl &&
        rect &&
        rect.width >= 32 &&
        rect.height >= 32;
      const bounds = visible
        ? {
            x: Math.max(0, rect.x),
            y: Math.max(0, rect.y),
            width: Math.min(rect.width, window.innerWidth - Math.max(0, rect.x)),
            height: Math.min(rect.bottom, window.innerHeight) - Math.max(0, rect.y),
          }
        : null;
      const args =
        bounds && selectedId && bounds.height >= 32 && bounds.width >= 32
          ? { action: "show", org, tab: selectedId, url, bounds, hidden: background }
          : { action: "hide", org };
      const key = `${loginEpoch}:${JSON.stringify(args)}`;
      if (key === previous) return;
      previous = key;
      void command(args, () => live).catch((e) => {
        if (live) setError(errorMessage(e, words.loadFailed));
      });
    };
    sync();
    const observer = new ResizeObserver(sync);
    if (host.current) observer.observe(host.current);
    if (toolbar.current) observer.observe(toolbar.current);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    return () => {
      live = false;
      observer.disconnect();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      if (visibleOwner === me) {
        setVisibleOwner(null);
        ignoreOptional(command({ action: "hide", org }));
      }
    };
  }, [
    active,
    suspended,
    org,
    selectedId,
    hasUrl,
    background,
    loginEpoch,
    importOpen,
    formOpen,
    savedLoginOpen,
    loginMenuOpen,
    changingLogin,
    words.loadFailed,
  ]);

  async function act(action: string, url?: string, more: { on?: boolean } = {}) {
    setError("");
    return await attempt(
      async () => {
        if (!selected) return;
        await command({ action, org, tab: selected.id, url, ...more });
      },
      (e) => {
        setError(errorMessage(e, words.failed));
      },
    );
  }
  function go(raw: string) {
    return attemptSync(
      () => {
        const url = address(raw);
        if (!selected) {
          openTab(org, url);
          return;
        }
        if (selected.url && nativeWorkspace) void act("navigate", url);
        else
          setSpaces((old) => ({
            ...old,
            [org]: (old[org] || []).map((t) =>
              t.id === selected.id ? { ...t, url, title: new URL(url).hostname } : t,
            ),
          }));
      },
      (e) => {
        setError(errorMessage(e, words.failed));
      },
    );
  }
  function closeTab(id: string) {
    if (nativeWorkspace)
      void command({ action: "close", org, tab: id }).catch((e) =>
        setError(errorMessage(e, words.failed)),
      );
    setSpaces((old) => {
      const rest = (old[org] || []).filter((t) => t.id !== id);
      return { ...old, [org]: rest.length ? rest : [blank()] };
    });
  }
  if (org === "all")
    return (
      <section className="browser-workspace" hidden={!active}>
        <div className="browser-host">
          <div className="browser-start">
            <Globe size={32} strokeWidth={1.3} />
            <h2>{words.perSpace}</h2>
            <p>
              {words.chooseOrg}
              <br />
              {words.keptApart}
            </p>
          </div>
        </div>
      </section>
    );
  return (
    <section
      className="browser-workspace"
      hidden={!active}
      aria-label={words.browser(tagLabel(org))}
    >
      <div
        className="browser-tabs app-tabbar app-tablist"
        role="tablist"
        aria-label={t("Browser tabs", "브라우저 탭")}
      >
        {tabs.map((tab) => (
          <div
            className={`browser-tab app-tab ${tab.id === selected?.id ? "active selected" : ""}`}
            key={tab.id}
          >
            <Pressable
              role="tab"
              aria-selected={tab.id === selected?.id}
              onClick={() => setSelection((old) => ({ ...old, [org]: tab.id }))}
            >
              <Globe size={15} />
              <span>{tab.title}</span>
            </Pressable>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("Close {title} tab", "{title} 탭 닫기", { title: tab.title })}
              onClick={() => closeTab(tab.id)}
            >
              <X />
            </Button>
          </div>
        ))}
        <Button variant="ghost" size="icon-sm" aria-label={newTab(t)} onClick={() => openTab(org)}>
          <Plus />
        </Button>
      </div>
      <div className="browser-toolbar" ref={toolbar}>
        <BrowserPageButtons
          disabled={!nativeWorkspace || !hasUrl}
          sound={!!selected?.sound}
          act={(action, more) => void act(action, undefined, more)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            go(input);
          }}
        >
          <Input
            aria-label={t("Web address", "웹 주소")}
            placeholder={t("Enter a web address", "웹 주소 입력")}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
          />
        </form>
        {catalog.length > 1 ? (
          <div className="browser-login-select">
            <Select
              label={t("Web tool sign-in space", "웹 도구 로그인 공간")}
              onOpenChange={setLoginMenuOpen}
              disabled={changingLogin}
              value={login.selected}
              options={catalog}
              onValueChange={(space) => {
                const option = catalog.find((row) => row.value === space);
                if (!option) return;
                const target = login.spaces.some((row) => row.id === space) ? org : option.org;
                setChangingLogin(true);
                void call("browser_login_select", { org: target, space })
                  .then(() => {
                    if (target !== org) onAccountTagChange?.(target);
                    else {
                      setLogin((v) => ({ ...v, selected: space }));
                      setLoginEpoch((v) => v + 1);
                    }
                  })
                  .catch((e) => setError(errorMessage(e, words.failed)))
                  .finally(() => setChangingLogin(false));
              }}
            />
          </div>
        ) : (
          <span className="browser-profile">{tagLabel(org)}</span>
        )}
        {nativeWorkspace && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("Sign in from the vault", "금고에서 로그인 입력")}
            title={t("Sign in from the vault", "금고에서 로그인 입력")}
            disabled={!hasUrl}
            onClick={() => setSavedLoginOpen(true)}
          >
            <KeyRound />
          </Button>
        )}
        {nativeWorkspace && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("Fill the form with my info", "내 정보로 폼 채우기")}
            title={t("Fill the form with my info", "내 정보로 폼 채우기")}
            disabled={!hasUrl}
            onClick={() => setFormOpen(true)}
          >
            <UserRoundPen />
          </Button>
        )}
        {nativeWorkspace && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={words.chrome}
            title={words.chrome}
            onClick={() => setImportOpen(true)}
          >
            <Download />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("Open in default browser", "기본 브라우저에서 열기")}
          aria-label={t("Open in default browser", "기본 브라우저에서 열기")}
          disabled={!nativeWorkspace || !hasUrl}
          onClick={() => void act("external", selectedUrl)}
        >
          <ArrowUpRight />
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
      <div className="browser-host" ref={host}>
        {(!hasUrl || !nativeWorkspace) && (
          <div className="browser-start">
            <Globe size={32} strokeWidth={1.3} />
            <h2>{words.browser(tagLabel(org))}</h2>
            <p>{nativeWorkspace ? words.shared : words.macOnly}</p>
            <div className="browser-shortcuts">
              {(
                [
                  ...connectors
                    .filter((c) => "org" in c && c.org === org)
                    .map((c): [string, string] => [c.name, c.url]),
                  ["ChatGPT", "https://chatgpt.com/"],
                  ["Figma", "https://www.figma.com/"],
                  ["Google", "https://www.google.com/"],
                ] satisfies [string, string][]
              ).map(([name, url]) => (
                <Button variant="outline" key={name} onClick={() => go(url)}>
                  {name}
                  <ArrowUpRight size={15} />
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
      {savedLoginOpen && selected && (
        <BrowserSavedLogin
          key={`${org}:${selected.id}`}
          org={org}
          tab={selected.id}
          onClose={() => setSavedLoginOpen(false)}
        />
      )}
      {formOpen && selected && (
        <BrowserAutofill
          key={`${org}:${selected.id}`}
          org={org}
          tab={selected.id}
          onClose={() => setFormOpen(false)}
        />
      )}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{words.chrome}</DialogTitle>
            <DialogDescription>{words.chromeHelp}</DialogDescription>
          </DialogHeader>
          <ChromeImport org={org} ko={displayLanguage() === "ko"} />
          <BrowserExtensionPanel tag={org} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
