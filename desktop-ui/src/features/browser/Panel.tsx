import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { signals } from "@/lib/signals";
import { useWindowEvent } from "@/lib/use-event";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { useDirectory } from "../organizations/store";
import { SharePreview } from "../remote/SharePreview";
import { ChromeImport } from "./ChromeImport";
import { ContactForm } from "./ContactForm";
import { ConversationChrome } from "./ConversationChrome";
import { PageActions } from "./PageActions";
import { SavedLogin } from "./SavedLogin";
import { type BrowserStep, browserSteps } from "./request";
type Tab = { id: string; org: string; url: string; step?: BrowserStep };
type Address = { org: string; tab: string; url: string };
type Bounds = { x: number; y: number; width: number; height: number };
type Target = { org: string; tab: string };
type Action =
  | { kind: "hide" }
  | (Target &
      (
        | { kind: "show"; url: string; bounds: Bounds }
        | { kind: "navigate"; url: string }
        | { kind: "reload" | "back" | "forward" | "close" }
      ));
let queue = Promise.resolve();
function control(request: Action) {
  const next = queue.then(() => {
    if (!isTauri()) throw Error("Open the desktop app to browse.");
    return invoke<void>("browser_control", { request });
  });
  queue = next.catch(() => {});
  return next;
}
let sessionTabs: Tab[] = [];
const lastTab = new Map<string, string>();
function checked(raw: string) {
  const url = new URL(raw.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw Error("Enter an HTTP(S) website address.");
  return url.href;
}
function newTab(org: string, raw: string, step?: BrowserStep) {
  if (!org.trim()) throw Error("Choose a browser organization.");
  const url = checked(raw);
  if (sessionTabs.length >= 32) throw Error("Close a tab before opening another.");
  const tab = { id: crypto.randomUUID(), org, url, step };
  sessionTabs = [...sessionTabs, tab];
  lastTab.set(org, tab.id);
  return tab;
}
export function currentBrowserTab(org: string) {
  return sessionTabs.find((t) => t.org === org && t.id === lastTab.get(org))?.id ?? null;
}
export function matchingBrowserTab(org: string, url: string) {
  const matches = sessionTabs.filter((t) => t.org === org && t.url === url);
  return (
    matches.find((t) => t.id === lastTab.get(org))?.id ??
    (matches.length === 1 ? (matches[0]?.id ?? null) : null)
  );
}
let linkTarget: Tab | null = null;
function takeLinkTarget() {
  const next = linkTarget;
  linkTarget = null;
  return next;
}
export function openBrowserLink(org: string, url: string, step?: BrowserStep) {
  linkTarget = newTab(org, url, step);
  window.location.hash = "browser";
  signals.browserOpen.send();
}
function viewportBounds(node: HTMLElement): Bounds | null {
  const rect = node.getBoundingClientRect();
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const width = Math.min(window.innerWidth, rect.right) - x;
  const height = Math.min(window.innerHeight, rect.bottom) - y;
  return width >= 16 && height >= 16 ? { x, y, width, height } : null;
}
function OrganizationTabs({ org, ko }: { org: string; ko: boolean }) {
  const [tabs, setTabs] = useState(() => sessionTabs.filter((t) => t.org === org));
  const [selected, setSelected] = useState(() => lastTab.get(org) ?? "");
  const [address, setAddress] = useState(
    () => sessionTabs.find((t) => t.id === lastTab.get(org))?.url ?? "",
  );
  const [error, setError] = useState("");
  const surface = useRef<HTMLDivElement>(null);
  const relayout = useRef(() => {});
  useWindowEvent("resize", () => relayout.current(), { on: !!selected });
  useWindowEvent("scroll", () => relayout.current(), { on: !!selected, capture: true });
  const tab = tabs.find((t) => t.id === selected);
  const currentUrl = useRef(tab?.url ?? "");
  useLayoutEffect(() => {
    currentUrl.current = tab?.url ?? "";
  }, [tab?.url]);
  function refresh() {
    setTabs(sessionTabs.filter((t) => t.org === org));
  }
  function choose(t: Tab) {
    lastTab.set(org, t.id);
    setSelected(t.id);
    setAddress(t.url);
    setError("");
  }
  useEffect(() => {
    if (!selected) return;
    const node = surface.current;
    if (!node) return;
    let active = true;
    let frame = 0;
    let previous = "";
    function layout() {
      if (!node || !active) return;
      const bounds = viewportBounds(node);
      const key = JSON.stringify(bounds);
      if (previous === key) return;
      previous = key;
      const op: Action = bounds
        ? { kind: "show", org, tab: selected, url: currentUrl.current, bounds }
        : { kind: "hide" };
      void control(op).catch((cause) => {
        if (active) {
          previous = "";
          setError(String(cause));
        }
      });
    }
    function resize() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(layout);
    }
    layout();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(node);
    if (node.parentElement) observer?.observe(node.parentElement);
    relayout.current = resize;
    return () => {
      active = false;
      relayout.current = () => {};
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
      void control({ kind: "hide" }).catch(() => {});
    };
  }, [org, selected]);
  useEffect(() => {
    const internals = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
      .__TAURI_INTERNALS__;
    if (!isTauri() || typeof internals?.transformCallback !== "function") return;
    let active = true;
    const stop = listen<Address>("t2e:browser-address", ({ payload }) => {
      if (!active || payload.org !== org) return;
      const item = sessionTabs.find((t) => t.id === payload.tab && t.org === org);
      if (!item) return;
      if (item.url !== payload.url) item.step = undefined;
      item.url = payload.url;
      setTabs(sessionTabs.filter((t) => t.org === org));
      if (selected === item.id) setAddress(item.url);
    }).catch(() => undefined);
    return () => {
      active = false;
      void stop.then((fn) => fn?.()).catch(() => {});
    };
  }, [org, selected]);
  function add() {
    try {
      const next = newTab(org, address);
      refresh();
      choose(next);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function action(kind: "back" | "forward" | "reload" | "close" | "navigate") {
    if (!tab) return;
    try {
      setError("");
      const target = { org, tab: tab.id };
      if (kind === "navigate") {
        const url = checked(address);
        await control({ kind, url, ...target });
        sessionTabs = sessionTabs.map((item) =>
          item.id === tab.id ? { ...item, url, step: undefined } : item,
        );
        refresh();
      } else if (kind === "close") {
        await attempt(
          async () => {
            await control({ kind, ...target });
          },
          async (cause) => {
            if (!String(cause).includes("This tab is closed")) throw cause;
          },
        );
        sessionTabs = sessionTabs.filter((t) => t.id !== tab.id);
        refresh();
        const next = sessionTabs.find((t) => t.org === org);
        if (next) {
          choose(next);
        } else {
          lastTab.delete(org);
          setSelected("");
          setAddress("");
        }
      } else await control({ kind, ...target });
    } catch (cause) {
      setError(String(cause));
    }
  }
  return (
    <>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (tab) void action("navigate");
          else add();
        }}
      >
        <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-[13px] font-medium">
          {ko ? "웹 주소" : "Website address"}
          <Input
            type="url"
            placeholder="https://"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <Button type="button" disabled={!address.trim()} onClick={add}>
          {ko ? "새 탭" : "New tab"}
        </Button>
        {tab && <Button type="submit">{ko ? "이동" : "Go"}</Button>}
      </form>
      {tabs.length > 0 && (
        <nav aria-label={ko ? "웹 탭" : "Website tabs"} className="flex flex-wrap gap-1">
          {tabs.map((t) => (
            <Button
              type="button"
              variant="ghost"
              aria-current={t.id === selected ? "page" : undefined}
              key={t.id}
              onClick={() => choose(t)}
            >
              {new URL(t.url).host}
            </Button>
          ))}
        </nav>
      )}
      <ChromeImport org={org} ko={ko} />
      {tab && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => void action("back")}>
            {ko ? "뒤로" : "Back"}
          </Button>{" "}
          <Button variant="outline" onClick={() => void action("forward")}>
            {ko ? "앞으로" : "Forward"}
          </Button>{" "}
          <Button variant="outline" onClick={() => void action("reload")}>
            {ko ? "새로고침" : "Reload"}
          </Button>{" "}
          <Button variant="outline" onClick={() => void action("close")}>
            {ko ? "탭 닫기" : "Close tab"}
          </Button>
        </div>
      )}
      {tab && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(tab.url).hostname) && (
        <SharePreview key={tab.id} org={org} tab={tab.id} ko={ko} />
      )}
      {tab && <SavedLogin key={tab.id + tab.url} org={org} tab={tab.id} url={tab.url} ko={ko} />}
      {tab?.step && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {ko ? "요청된 작업" : "Requested step"} · {browserSteps[tab.step][ko ? 1 : 0]}
        </p>
      )}
      {tab?.url.startsWith("https://") && (
        <PageActions key={tab.id + tab.url} org={org} tab={tab.id} url={tab.url} ko={ko} />
      )}
      {tab && <ConversationChrome key={org + tab.id} org={org} url={tab.url} ko={ko} />}
      <ContactForm key={tab?.id ?? org} org={org} tab={tab?.id} ko={ko} />
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {tab && (
        <div
          ref={surface}
          style={{ height: "min(52vh, 560px)", minHeight: "180px", marginBlock: "12px" }}
        />
      )}
    </>
  );
}
export default function BrowserPanel({ language }: { language: "en" | "ko" }) {
  const { directory, error } = useDirectory();
  const [choice, setChoice] = useState(linkTarget?.org ?? "");
  const [opened, setOpened] = useState(linkTarget?.id ?? "");
  const consume = () => {
    const next = takeLinkTarget();
    if (!next) return;
    setChoice(next.org);
    setOpened(next.id);
  };
  signals.browserOpen.useOn(consume);
  const consumeOnMount = useEffectEvent(consume);
  useEffect(() => consumeOnMount(), []);
  const ko = language === "ko";
  if (error) return <p role="alert">{error}</p>;
  if (!directory) return null;
  const options = directory.organizations;
  const org = options.some((o) => o.id === choice)
    ? choice
    : (directory.current ?? options[0]?.id ?? "");
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
      <h2 className="text-base font-semibold">{ko ? "내장 브라우저" : "Built-in browser"}</h2>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        {ko ? "브라우저 조직" : "Browser organization"}
        <Select
          label={ko ? "브라우저 조직" : "Browser organization"}
          value={org}
          onValueChange={setChoice}
          options={options.map((o) => ({ value: o.id, label: o.name }))}
        />
      </label>
      {org && <OrganizationTabs key={org + opened} org={org} ko={ko} />}
    </section>
  );
}
