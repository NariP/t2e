import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import manifest from "../../../addons/youtube-player/artifact.json";
import view from "../../../addons/youtube-player/panels/player.json";
import { readProfileSection } from "../../bridge/profile";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { reviewedAddon } from "../artifacts/reviewed";
import type { GuideState } from "../onboarding/model";
import { useDirectory } from "../organizations/store";
import { type Collection, type Playback, embedSource, videoId } from "./player";
import { embedOrigin, playbackTime, usePlayhead } from "./playhead";

const channel = "t2e.youtube.v1";
export const isYoutube = reviewedAddon(manifest, { "panels/player.json": view });
function Player({
  org,
  profile,
  visible,
  ko,
}: { org: string; profile: string | null; visible: boolean; ko: boolean }) {
  const surface = useRef<HTMLIFrameElement>(null);
  const player = useRef<HTMLIFrameElement>(null);
  const [lists, setLists] = useState<Collection[]>([]);
  const [notice, setNotice] = useState("");
  const [remove, setRemove] = useState<string | null>(null);
  const [active, setActive] = useState<Playback | null>(null);
  const last = useRef(0);
  const writing = useRef(false);
  const request = useCallback(
    <T,>(payload: Record<string, unknown>) =>
      invoke<T>("youtube_library", { organization: org, profile, request: payload }),
    [org, profile],
  );
  const refresh = useCallback(async () => {
    const revision = ++last.current;
    const rows = await request<Collection[]>({ op: "list" });
    if (revision === last.current) setLists(rows);
  }, [request]);
  useEffect(() => {
    void refresh().catch((e) => setNotice(String(e)));
    return () => {
      last.current++;
    };
  }, [refresh]);
  const post = useCallback(
    () => surface.current?.contentWindow?.postMessage({ channel, op: "state", lists, notice }, "*"),
    [lists, notice],
  );
  useEffect(() => post(), [post]);
  useEffect(() => {
    async function receive(event: MessageEvent) {
      if (
        event.source !== surface.current?.contentWindow ||
        !event.source ||
        event.origin !== "null"
      )
        return;
      const d = event.data;
      if (!d || d.channel !== channel) return;
      if (d.op === "ready") {
        post();
        return;
      }
      if (writing.current) return;
      writing.current = true;
      await attempt(
        async () => {
          const found = lists.find((x) => x.id === d.id);
          switch (d.op) {
            case "search":
              if (!profile)
                throw new Error(
                  ko ? "Chrome 프로필을 먼저 연결하세요." : "Pair a Chrome profile first.",
                );
              if (typeof d.query === "string")
                await invoke("youtube_search", { organization: org, profile, query: d.query });
              break;
            case "create":
              if (typeof d.name === "string") {
                await request({ op: "save", name: d.name, tracks: [] });
                await refresh();
              }
              break;
            case "track": {
              const list = lists.find((x) => x.id === d.playlist);
              if (!list || typeof d.video !== "string" || typeof d.title !== "string") break;
              const id = videoId(d.video.trim());
              if (!id) throw new Error("Invalid YouTube video.");
              if (list.tracks.some((t) => t.id === id)) break;
              await request({
                op: "save",
                id: list.id,
                name: list.name,
                remote: list.remote,
                tracks: [...list.tracks, { id, title: d.title }],
              });
              await refresh();
              break;
            }
            case "remove":
              if (found) setRemove(found.id);
              break;
            case "play":
              if (found) {
                const index = Number.isInteger(d.index) ? d.index : 0;
                if (!found.remote && !found.tracks[index]) break;
                setActive({ title: found.name, remote: found.remote, index, tracks: found.tracks });
              }
              break;
          }
          setNotice("");
        },
        (e) => setNotice(String(e)),
        () => {
          writing.current = false;
        },
      );
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [lists, org, profile, post, refresh, request, ko]);
  const header = document.getElementById("media-controls");
  const src = active ? embedSource(active) : null;
  const playhead = usePlayhead(player, src);
  const control = (func: string) =>
    player.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func, args: [] }),
      embedOrigin,
    );
  return (
    <>
      {visible && (
        <iframe
          ref={surface}
          title="YouTube library"
          sandbox="allow-scripts"
          src="/youtube-player/index.html"
          onLoad={post}
          style={{ width: "100%", minHeight: 300, border: 0 }}
        />
      )}
      {visible && remove && (
        <div>
          <p>{ko ? "재생목록을 삭제할까요?" : "Delete this playlist?"}</p>
          <Button
            variant="destructive"
            onClick={async () => {
              try {
                await request({ op: "remove", id: remove });
                setRemove(null);
                await refresh();
              } catch (e) {
                setNotice(String(e));
              }
            }}
          >
            {ko ? "삭제" : "Delete"}
          </Button>
          <Button onClick={() => setRemove(null)}>{ko ? "취소" : "Cancel"}</Button>
        </div>
      )}
      {src && active && (
        <section aria-label="Mini player">
          {header &&
            createPortal(
              <>
                {" "}
                <header aria-label={ko ? "헤더 플레이어" : "Playback header"}>
                  <p>{active.tracks[active.index]?.title ?? active.title}</p>
                  {playhead && (
                    <output>
                      {playhead.mode === 2
                        ? ko
                          ? "일시정지"
                          : "Paused"
                        : playhead.mode === 1
                          ? ko
                            ? "재생 중"
                            : "Playing"
                          : ko
                            ? "재생 위치"
                            : "Position"}{" "}
                      · {playbackTime(playhead.position)}
                    </output>
                  )}
                  <Button onClick={() => control("playVideo")}>{ko ? "재생" : "Play"}</Button>
                  <Button onClick={() => control("pauseVideo")}>{ko ? "일시정지" : "Pause"}</Button>
                  <Button
                    onClick={() =>
                      active.remote
                        ? control("nextVideo")
                        : setActive({ ...active, index: (active.index + 1) % active.tracks.length })
                    }
                  >
                    {ko ? "다음" : "Next"}
                  </Button>
                  <Button onClick={() => setActive(null)}>{ko ? "종료" : "Stop"}</Button>
                </header>
              </>,
              header,
            )}
          <iframe
            id="t2e-player"
            ref={player}
            title="YouTube playback"
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; encrypted-media; fullscreen"
            referrerPolicy="strict-origin-when-cross-origin"
            src={src}
            style={{ width: visible ? "100%" : 210, height: visible ? 220 : 120 }}
          />
        </section>
      )}
      {notice && <p role="alert">{notice}</p>}
    </>
  );
}

export function YoutubeAddon({ visible }: { visible: boolean }) {
  const { directory } = useDirectory();
  const [guide, setGuide] = useState<GuideState | null>(null);
  const [selection, select] = useState("");
  const [chosen, choose] = useState("");
  useEffect(() => {
    let alive = true;
    const read = () =>
      void readProfileSection<GuideState>("onboarding")
        .then((s) => {
          if (alive) setGuide(s);
        })
        .catch(() => {});
    read();
    window.addEventListener("t2e:guide", read);
    return () => {
      alive = false;
      window.removeEventListener("t2e:guide", read);
    };
  }, []);
  if (!directory) return null;
  const permitted = directory.organizations.some((row) => row.id === selection) ? selection : "";
  const org =
    directory.current ||
    (directory.organizations.length === 1 ? directory.organizations[0].id : permitted);
  const profiles = guide?.chrome[org] ?? [];
  const profile = profiles.some((row) => row.id === chosen)
    ? chosen
    : profiles.length === 1
      ? profiles[0].id
      : null;
  const ko = guide?.language === "ko";
  return (
    <>
      {visible && !directory.current && directory.organizations.length > 1 && (
        <Label>
          {ko ? "조직" : "Organization"}
          <Select value={org} onChange={(e) => select(e.target.value)}>
            <option value="">—</option>
            {directory.organizations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Label>
      )}
      {visible && org && profiles.length > 1 && (
        <Label>
          {ko ? "Chrome 프로필" : "Chrome profile"}
          <Select value={profile ?? ""} onChange={(e) => choose(e.target.value)}>
            <option value="">—</option>
            {profiles.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Label>
      )}
      {org && (
        <Player
          key={JSON.stringify([org, profile])}
          org={org}
          profile={profile}
          visible={visible}
          ko={ko}
        />
      )}
    </>
  );
}
