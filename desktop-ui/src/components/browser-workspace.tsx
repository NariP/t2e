import { ChromeImport } from "@/features/browser/ChromeImport";
import { publishBrowserTabs } from "@/features/browser/open-tabs";
import { attempt, attemptSync } from "@/lib/attempt";
import {
  type BrowserLoginState,
  browserLoginOptions,
  browserTags,
} from "@/lib/browser-login-options";
import { displayLanguage, errorMessage, ignoreOptional, optionalRead } from "@/lib/error-text";
import { onKeptDrop, useKept } from "@/lib/kept-state";
import { tagLabel } from "@/lib/orgs";
import { call, nativeWorkspace } from "@/lib/workspace";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Download,
  Globe,
  KeyRound,
  Plus,
  RotateCw,
  UserRoundPen,
  X,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import connectors from "../../connectors/registry.json";
import { BrowserAutofill } from "./browser-autofill";
import { BrowserExtensionPanel } from "./browser-extension-panel";
import { BrowserSavedLogin } from "./browser-saved-login";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Pressable } from "./ui/rows";
import { Select } from "./ui/select";
import "@/browser.css";

type BrowserTab = { id: string; url: string; title: string };
export type BrowserSeed = {
  autofill?: boolean;
  id?: string;
  org: string;
  url: string;
  nonce: number;
};
type Update = { org: string; id: string; url?: string; title?: string };
type Popup = { org: string; url: string };
const blank = (): BrowserTab => ({ id: crypto.randomUUID(), url: "", title: "새 탭" });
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
    throw new Error("http 또는 https 웹 주소를 입력해 주세요.");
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    let live = true;
    if (nativeWorkspace && browserTags.some((tag) => tag === org)) {
      const tags = allAccounts ? [...browserTags] : [org];
      void Promise.all(
        tags.map(async (tag) => ({
          org: tag,
          ...(await call<BrowserLoginState>("browser_login_spaces", { org: tag })),
        })),
      )
        .then((groups) => {
          if (!live) return;
          const current = groups.find((group) => group.org === org);
          if (current) setLogin(current);
          setCatalog(
            allAccounts
              ? browserLoginOptions(groups)
              : (groups[0]?.spaces ?? []).map((space) => ({
                  value: space.id,
                  label: space.id === org ? `${tagLabel(org)} · 기본 로그인` : space.label,
                  org,
                })),
          );
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "브라우저 탭을 불러오지 못했어요."));
        });
    }
    return () => {
      live = false;
    };
  }, [org, active, allAccounts]);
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
      title: url ? new URL(url).hostname : "새 탭",
    };
    setSpaces((old) => ({
      ...old,
      [space]: [...(old[space] || []).filter((t) => t.url && t.id !== next.id), next],
    }));
    setSelection((old) => ({ ...old, [space]: next.id }));
  };
  const [lastSeed, setLastSeed] = useKept("browser-seed", 0);
  const openSeed = useEffectEvent(() => {
    if (seed && seed.nonce !== lastSeed && seed.org === org) {
      setLastSeed(seed.nonce);
      openTab(seed.org, seed.url, seed.id);
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    openSeed();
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
      listen<Update>("t2e:browser-title", ({ payload }) => onUpdate(payload)),
      listen<Popup>("t2e:browser-popup", ({ payload }) => onPopup(payload)),
    ];
    return () => {
      for (const p of subscriptions) void p.then((unlisten) => unlisten());
    };
  }, []);
  const hasUrl = Boolean(selected?.url);
  const urlNow = useEffectEvent(() => selected?.url);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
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
      const key = JSON.stringify(args);
      if (key === previous) return;
      previous = key;
      void command(args, () => live).catch((e) => {
        if (live) setError(errorMessage(e, "브라우저 탭을 불러오지 못했어요."));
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
  ]);

  async function act(action: string, url?: string) {
    setError("");
    return await attempt(
      async () => {
        if (!selected) return;
        await command({ action, org, tab: selected.id, url });
      },
      (e) => {
        setError(errorMessage(e, "브라우저 동작을 마치지 못했어요."));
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
        setError(errorMessage(e, "브라우저 동작을 마치지 못했어요."));
      },
    );
  }
  function closeTab(id: string) {
    if (nativeWorkspace)
      void command({ action: "close", org, tab: id }).catch((e) =>
        setError(errorMessage(e, "브라우저 동작을 마치지 못했어요.")),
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
            <h2>공간별 브라우저</h2>
            <p>
              사이드바에서 조직을 선택해 주세요.
              <br />각 공간의 탭과 로그인 상태가 따로 유지돼요.
            </p>
          </div>
        </div>
      </section>
    );
  return (
    <section
      className="browser-workspace"
      hidden={!active}
      aria-label={`${tagLabel(org)} 브라우저`}
    >
      <div className="browser-tabs app-tabbar app-tablist" role="tablist" aria-label="브라우저 탭">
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
              size="icon-xs"
              aria-label={`${tab.title} 탭 닫기`}
              onClick={() => closeTab(tab.id)}
            >
              <X size={14} />
            </Button>
          </div>
        ))}
        <Button variant="ghost" size="icon-sm" aria-label="새 탭" onClick={() => openTab(org)}>
          <Plus size={18} />
        </Button>
      </div>
      <div className="browser-toolbar" ref={toolbar}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="뒤로"
          disabled={!nativeWorkspace || !hasUrl}
          onClick={() => void act("back")}
        >
          <ArrowLeft size={17} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="앞으로"
          disabled={!nativeWorkspace || !hasUrl}
          onClick={() => void act("forward")}
        >
          <ArrowRight size={17} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="새로고침"
          disabled={!nativeWorkspace || !hasUrl}
          onClick={() => void act("reload")}
        >
          <RotateCw size={16} />
        </Button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            go(input);
          }}
        >
          <Input
            aria-label="웹 주소"
            placeholder="웹 주소 입력"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
          />
        </form>
        {catalog.length > 1 ? (
          <div className="browser-login-select">
            <Select
              label="웹 도구 로그인 공간"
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
                  .catch((e) => setError(errorMessage(e, "브라우저 동작을 마치지 못했어요.")))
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
            aria-label="금고에서 로그인 입력"
            title="금고에서 로그인 입력"
            disabled={!hasUrl}
            onClick={() => setSavedLoginOpen(true)}
          >
            <KeyRound size={17} />
          </Button>
        )}
        {nativeWorkspace && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="내 정보로 폼 채우기"
            title="내 정보로 폼 채우기"
            disabled={!hasUrl}
            onClick={() => setFormOpen(true)}
          >
            <UserRoundPen size={17} />
          </Button>
        )}
        {nativeWorkspace && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Chrome 프로필 연결"
            title="Chrome 프로필 연결"
            onClick={() => setImportOpen(true)}
          >
            <Download size={17} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          title="기본 브라우저에서 열기"
          aria-label="기본 브라우저에서 열기"
          disabled={!nativeWorkspace || !hasUrl}
          onClick={() => void act("external", selectedUrl)}
        >
          <ArrowUpRight size={17} />
        </Button>
      </div>
      {error && (
        <p role="alert" className="browser-error">
          {error}
        </p>
      )}
      <div className="browser-host" ref={host}>
        {(!hasUrl || !nativeWorkspace) && (
          <div className="browser-start">
            <Globe size={32} strokeWidth={1.3} />
            <h2>{tagLabel(org)} 브라우저</h2>
            <p>
              {nativeWorkspace
                ? "같은 로그인 공간의 웹 도구는 로그인 상태를 함께 사용해요."
                : "웹사이트는 설치한 T2E Mac 앱 안에서 열 수 있어요."}
            </p>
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
            <DialogTitle>Chrome 프로필 연결</DialogTitle>
            <DialogDescription>
              사용할 Chrome 프로필에서 확장을 연결해 주세요. 내장 브라우저에서도 사이트에 직접
              로그인할 수 있어요.
            </DialogDescription>
          </DialogHeader>
          <ChromeImport org={org} ko={displayLanguage() === "ko"} />
          <BrowserExtensionPanel tag={org} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
