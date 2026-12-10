import { useEffect, useRef, useState } from "react";
import { Sleep } from "../../features/storage/StoragePanel";
import { Button } from "../ui/button";
import type { Route } from "./Navigation";
import { Icon } from "./SidebarIcon";

type Tool = "music" | "energy" | "more";

export function HeaderTools({
  ko,
  onNavigate,
}: { ko: boolean; onNavigate: (route: Route) => void }) {
  const [tool, setTool] = useState<Tool | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const t = (en: string, kr: string) => (ko ? kr : en);
  useEffect(() => {
    if (!tool) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setTool(null);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      root.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      setTool(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", onEscape);
    };
  }, [tool]);
  const trigger = (id: Tool, icon: string, label: string) => (
    <Button
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      aria-expanded={tool === id}
      aria-controls={`header-${id}`}
      onClick={() => setTool(tool === id ? null : id)}
    >
      <Icon name={icon} />
    </Button>
  );
  function openMusic() {
    setTool(null);
    window.dispatchEvent(new CustomEvent("t2e:open-addon", { detail: "youtube" }));
  }
  const music = t("Music player", "음악 플레이어");
  const energy = t("Keep Mac awake", "잠자기 방지");
  const more = t("More screen tools", "화면 도구 더 보기");
  return (
    <div className="header-tools" ref={root}>
      {trigger("music", "Music2", music)}
      {trigger("energy", "Candy", energy)}
      {trigger("more", "MoreHorizontal", more)}
      <section
        id="header-music"
        className="header-popup youtube-mini-popover"
        aria-label={music}
        hidden={tool !== "music"}
      >
        <div className="youtube-mini-heading">
          <Button
            variant="ghost"
            aria-label={t("YouTube accounts and playlists", "YouTube 계정 및 재생목록 설정")}
            onClick={openMusic}
          >
            <Icon name="Settings2" size={16} />
          </Button>
        </div>
        <div id="media-controls" />
        <div className="youtube-mini-empty">
          <p>{t("Choose music to play.", "재생할 음악을 선택해 주세요.")}</p>
          <Button variant="outline" onClick={openMusic}>
            {t("Open YouTube", "YouTube 열기")}
          </Button>
        </div>
      </section>
      {tool === "energy" && (
        <section id="header-energy" className="header-popup" aria-label={energy}>
          <Sleep language={ko ? "ko" : "en"} />
        </section>
      )}
      {tool === "more" && (
        <div id="header-more" className="header-popup shell-overflow-menu">
          {(
            [
              ["remote", "Smartphone", t("Remote connection", "원격 연결")],
              ["jobs", "AudioLines", t("Execution status", "실행 현황")],
              ["settings", "Settings2", t("Connections and settings", "연결 및 설정")],
            ] as const
          ).map(([route, icon, label]) => (
            <Button
              key={route}
              variant="ghost"
              onClick={() => {
                setTool(null);
                onNavigate(route);
              }}
            >
              <Icon name={icon} size={16} />
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
