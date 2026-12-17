import { type BrowserSeed, BrowserWorkspace } from "@/components/browser-workspace";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Item, MenuButton } from "@/components/ui/rows";
import { Select } from "@/components/ui/select";
import {
  ArrowLeft,
  AudioLines,
  Check,
  ExternalLink,
  MonitorOff,
  MonitorPlay,
  Pause,
  Plus,
  Search,
  Settings2,
  Trash2,
} from "@/features/addons/icons";
import type { AddonPanelProps } from "@/features/addons/native-types";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional, optionalRead } from "@/lib/error-text";
import { isShared } from "@/lib/orgs";
import { mutateRecord, readRecords, watchRecords } from "@/lib/records";
import { withSharedRecords } from "@/lib/shared-records";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { useWindowVisible } from "@/lib/use-event";
import { call, nativeWorkspace } from "@/lib/workspace";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { YoutubePlayerControls } from "./controls.tsx";
import { controlPage } from "./page.ts";
import { type YoutubeTrack, sameYoutubeCatalog, youtubeQueue } from "./queue.ts";
import { ADDON_KEY, takeYoutube } from "./request.ts";
import { type Playback, publishYoutubePlayer, removeYoutubePlayer } from "./state.ts";
import "./player.css";
const withoutSharedMark = <T extends { id: string }>(row: T): T => {
  const { shared: _shared, ...rest } = row as T & { shared?: boolean };
  return rest as T;
};
type Profile = { id: string; name: string; shared?: boolean };
type Playlist = {
  id: string;
  name: string;
  url?: string;
  tracks?: YoutubeTrack[];
  createdAt?: string;
  shared?: boolean;
};
type Tab = { id: string; url: string };
type CatalogPage = { items: YoutubeTrack[]; url: string };
function TrackPlayItem({
  track,
  current,
  onPlay,
  children,
}: { track: YoutubeTrack; current: boolean; onPlay: (id: string) => void; children: ReactNode }) {
  return (
    <Item
      className="youtube-result-play"
      aria-current={current ? true : undefined}
      aria-label={`${track.title} 재생`}
      onClick={() => onPlay(track.id)}
    >
      {children}
    </Item>
  );
}
const catalogs = new Map<string, { items: YoutubeTrack[]; at: number }>();
type PanelPrefs = {
  shuffle: boolean;
  setShuffle: Dispatch<SetStateAction<boolean>>;
  repeat: "off" | "all" | "one";
  setRepeat: Dispatch<SetStateAction<"off" | "all" | "one">>;
  showBrowser: boolean;
  setShowBrowser: Dispatch<SetStateAction<boolean>>;
};
const nextRepeat: Record<PanelPrefs["repeat"], PanelPrefs["repeat"]> = {
  off: "all",
  all: "one",
  one: "off",
};
function playbackLabel(player: Playback) {
  if (player.ended) return "재생 완료";
  return player.paused ? "일시정지" : "재생 중";
}
export function YoutubePanel(props: AddonPanelProps) {
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<"off" | "all" | "one">("off");
  const [showBrowser, setShowBrowser] = useState(false);
  return (
    <YoutubePanelBody
      key={props.org}
      {...props}
      prefs={{ shuffle, setShuffle, repeat, setRepeat, showBrowser, setShowBrowser }}
    />
  );
}
function YoutubePanelBody({
  addon,
  org,
  active,
  accountTag,
  prefs,
}: AddonPanelProps & { prefs: PanelPrefs }) {
  const { shuffle, setShuffle, repeat, setRepeat, showBrowser, setShowBrowser } = prefs;
  const [player, setPlayer] = useState<Playback>({ ready: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addingPlaylist, setAddingPlaylist] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [profile, setProfile] = useState("");
  const [accountName, setAccountName] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [search, setSearch] = useState("");
  const [seed, setSeed] = useState<BrowserSeed | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [playTab, setPlayTab] = useState<Tab | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Playlist | null>(null);
  const [results, setResults] = useState<YoutubeTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [catalog, setCatalog] = useState<{ id: string; label: string; url: string } | null>(null);
  const [selectedList, setSelectedList] = useState("");
  const [addTo, setAddTo] = useState("");
  const [queue, setQueue] = useState<YoutubeTrack[]>([]);
  const [cursor, setCursor] = useState(0);
  const [playRequest, setPlayRequest] = useState<{ id: string; nonce: number } | null>(null);
  const profileKey = `youtube-profiles-${org}`;
  const playlistKey = `youtube-playlists-${org}`;
  const space = `yt:${encodeURIComponent(org === "all" ? "personal" : org)}:${encodeURIComponent(profile)}`;
  const playingId = useRef("");
  const catalogId = useRef("");
  const advancing = useRef(false);
  const owner = useRef(Symbol("youtube"));
  const [menuOpen, setMenuOpen] = useState(false);
  const [playingList, setPlayingList] = useState("");
  const loadedOrg = useRef("");
  const select = useCallback((value: Tab) => {
    setTab(value);
    if (value.id === playingId.current) setPlayTab(value);
  }, []);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void Promise.all([
        readRecords<Profile[]>(profileKey, []),
        readRecords<Playlist[]>(playlistKey, []),
        isShared(org)
          ? Promise.resolve([] as Profile[])
          : readRecords<Profile[]>("youtube-profiles-shared", []),
        isShared(org)
          ? Promise.resolve([] as Playlist[])
          : readRecords<Playlist[]>("youtube-playlists-shared", []),
      ])
        .then(([ownProfiles, ownLists, sharedProfiles, sharedLists]) => {
          if (!live) return;
          const p = withSharedRecords(ownProfiles, sharedProfiles);
          const merged = withSharedRecords(ownLists, sharedLists);
          loadedOrg.current = org;
          setProfiles(p);
          setPlaylists(
            merged.filter(
              (row, index) =>
                !row.url || merged.findIndex((other) => other.url === row.url) === index,
            ),
          );
          setProfile((current) =>
            p.some((x) => x.id === current)
              ? current
              : p.find((x) => x.id === readStored(`t2e.youtube-account.${org}`))?.id ||
                p[0]?.id ||
                "",
          );
          setReady(true);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "유튜브 목록을 불러오지 못했어요."));
        });
    refresh();
    const unwatch = [
      ...new Set([profileKey, playlistKey, "youtube-profiles-shared", "youtube-playlists-shared"]),
    ].map((key) => watchRecords(key, refresh));
    return () => {
      live = false;
      for (const fn of unwatch) fn();
    };
  }, [profileKey, playlistKey, org]);
  useEffect(() => {
    if (profile) writeStored(`t2e.youtube-account.${org}`, profile);
  }, [profile, org]);
  async function saveRow<T extends { id: string }>(key: string, row: T | null, expected: T | null) {
    setBusy(true);
    setError("");
    return await attempt(
      async () => {
        const target = row || expected;
        if (!target) throw Error("저장할 항목이 없어요.");
        await mutateRecord(
          key,
          target.id,
          row ? withoutSharedMark(row) : null,
          expected ? withoutSharedMark(expected) : null,
        );
        return true;
      },
      (e) => {
        setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
        return false;
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function navigate(target: string, kind: "play" | "catalog" | "login") {
    if (!profile) {
      setError("먼저 재생할 계정 공간을 추가해 주세요.");
      return;
    }
    const ref = kind === "play" ? playingId : catalogId;
    const existing = ref.current;
    const id = existing || crypto.randomUUID();
    ref.current = id;
    return await attempt(
      async () => {
        if (existing)
          await call("browser_action", { action: "navigate", org: space, tab: id, url: target });
        setSeed({ id, org: space, url: target, nonce: Date.now() });
        if (kind === "play") setPlayTab({ id, url: target });
        setError("");
        return id;
      },
      (e) => {
        setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
        return undefined;
      },
    );
  }
  async function searchTracks(query: string) {
    if (!query.trim()) return;
    const target = `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
    const cached = catalogs.get(`${space}:${target}`);
    setSelectedList("");
    setError("");
    setCatalog(null);
    if (cached && Date.now() - cached.at < 300000) {
      setResults(cached.items);
      setLoading(false);
      setCatalog({ id: "cached", label: "검색 결과 · 첫 페이지", url: target });
      return;
    }
    setResults([]);
    setLoading(true);
    const id = await navigate(target, "catalog");
    if (id) setCatalog({ id, label: "검색 결과 · 첫 페이지", url: target });
    else setLoading(false);
  }
  function showList(p: Playlist) {
    setSelectedList(p.id);
    setError("");
    setCatalog(null);
    if (p.tracks) {
      setResults(p.tracks);
      setLoading(false);
    } else if (p.url) {
      setResults([]);
      setLoading(true);
    }
  }
  async function openList(p: Playlist) {
    showList(p);
    if (p.tracks || !p.url) return;
    const id = await navigate(p.url, "catalog");
    if (id) setCatalog({ id, label: p.name, url: p.url });
    else setLoading(false);
  }
  const visible = useWindowVisible();
  useEffect(() => {
    if (!catalog || !active || !visible || !nativeWorkspace || !loading || tab?.id !== catalog.id)
      return;
    let live = true;
    let inflight = false;
    const deadline = Date.now() + 12000;
    const read = async () => {
      if (inflight) return;
      inflight = true;
      return await attempt(
        async () => {
          const data = await controlPage<CatalogPage>(
            { addon, org: space, tab: catalog.id },
            "catalog",
          );
          if (!live) return;
          if (sameYoutubeCatalog(data.url, catalog.url) && data.items?.length) {
            setResults(data.items);
            setLoading(false);
            const cache = catalogs;
            const key = `${space}:${catalog.url}`;
            cache.delete(key);
            cache.set(key, { items: data.items, at: Date.now() });
            if (cache.size > 20) {
              const [oldest] = cache.keys();
              if (oldest !== undefined) cache.delete(oldest);
            }
          } else if (Date.now() >= deadline) {
            setLoading(false);
            setError("곡을 찾지 못했어요. 영상 화면에서 로그인·검색 상태를 확인해 주세요.");
          }
        },
        (e) => {
          if (live && Date.now() >= deadline) {
            setLoading(false);
            setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
          }
        },
        () => {
          inflight = false;
        },
      );
    };
    void read();
    const timer = setInterval(() => void read(), 400);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [addon, catalog, loading, active, visible, space, tab?.id]);
  async function playTrack(track: YoutubeTrack[] | YoutubeTrack, index = 0) {
    const song = Array.isArray(track) ? track[index] : track;
    if (!song) return;
    advancing.current = true;
    setPlayer({ ready: false });
    const id = await navigate(song.url, "play");
    if (id) setPlayRequest({ id: song.id, nonce: Date.now() });
    else advancing.current = false;
  }
  function start(tracks: YoutubeTrack[], selected: string) {
    setPlayingList(selectedList);
    const next = youtubeQueue(tracks, selected, shuffle);
    if (!next.length) return;
    setQueue(next);
    setCursor(0);
    void playTrack(next);
  }
  async function control(action: string, value?: number) {
    if (!playTab) {
      setError("재생할 곡을 선택해 주세요.");
      return;
    }
    await attempt(
      async () => {
        const v = await controlPage<Playback>(
          { addon, org: space, tab: playTab.id },
          action,
          value,
        );
        if (v.error) throw new Error(v.error);
        setPlayer(v);
        setError("");
      },
      (e) => {
        setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
      },
    );
  }
  function move(direction: number) {
    if (!queue.length || advancing.current) return;
    const index = cursor + direction;
    if (index < 0 || index >= queue.length) {
      if (repeat !== "all") return;
      const next = (index + queue.length) % queue.length;
      setCursor(next);
      void playTrack(queue, next);
    } else {
      setCursor(index);
      void playTrack(queue, index);
    }
  }
  function runControl(action: string, value?: number) {
    if (action === "shuffle") {
      setShuffle((v) => !v);
      const current = queue[cursor];
      if (current) {
        setQueue([
          ...queue.slice(0, cursor),
          ...youtubeQueue(queue.slice(cursor), current.id, !shuffle),
        ]);
      }
      return;
    }
    if (action === "repeat") {
      setRepeat((mode) => nextRepeat[mode]);
      return;
    }
    if (action === "next" || action === "previous") {
      move(action === "next" ? 1 : -1);
      return;
    }
    void control(action, value);
  }
  const playTabId = playTab?.id;
  useEffect(() => {
    if (!playTabId || !playRequest || !nativeWorkspace) return;
    let live = true;
    let inflight = false;
    let attempts = 0;
    const play = async () => {
      if (inflight) return;
      inflight = true;
      return await attempt(
        async () => {
          const state = await controlPage<Playback>({ addon, org: space, tab: playTabId }, "state");
          if (!live) return;
          if (state.ready && state.videoId === playRequest.id) {
            const result = await controlPage<Playback>(
              { addon, org: space, tab: playTabId },
              "play",
            );
            if (live) {
              setPlayer(result);
              setPlayRequest(null);
              advancing.current = false;
              if (result.error) setError(result.error);
            }
          } else {
            attempts += 1;
            if (attempts >= 25) {
              setPlayRequest(null);
              advancing.current = false;
              setError("재생 준비가 지연돼요. 영상 화면에서 재생 버튼을 눌러 주세요.");
            }
          }
        },
        (e) => {
          if (!live) return;
          attempts += 1;
          if (attempts >= 25) {
            setPlayRequest(null);
            advancing.current = false;
            setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
          }
        },
        () => {
          inflight = false;
        },
      );
    };
    const timer = setInterval(() => void play(), 700);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [addon, playTabId, playRequest, space]);
  const advanceIfEnded = useEffectEvent((now: Playback) => {
    if (!now.ended || advancing.current || !queue[cursor] || now.videoId !== queue[cursor].id)
      return;
    if (repeat === "one") {
      void playTrack(queue, cursor);
    } else move(1);
  });
  const lastVideoId = useRef<string | undefined>(undefined);
  const syncVideoView = useEffectEvent((tabId: string) => {
    ignoreOptional(controlPage({ addon, org: space, tab: tabId }, "video_view", embedded ? 1 : 0));
  });
  useEffect(() => {
    if (!playTabId || !nativeWorkspace) return;
    let live = true;
    let inflight = false;
    const refresh = async () => {
      if (inflight) return;
      inflight = true;
      await optionalRead(async () => {
        const v = await controlPage<Playback>({ addon, org: space, tab: playTabId }, "state");
        if (live) {
          setPlayer(v);
          if (v.videoId !== lastVideoId.current) {
            lastVideoId.current = v.videoId;
            syncVideoView(playTabId);
          }
          advanceIfEnded(v);
        }
      });
      inflight = false;
    };
    void refresh();
    const timer = setInterval(() => void refresh(), active ? 1500 : 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [addon, active, space, playTabId]);
  const embedded = showBrowser && !settingsOpen && !!playTab && tab?.id === playTab.id;
  useEffect(() => {
    if (!playTabId || !nativeWorkspace) return;
    ignoreOptional(
      controlPage({ addon, org: space, tab: playTabId }, "video_view", embedded ? 1 : 0),
    );
  }, [addon, embedded, space, playTabId]);
  const displayedPlayer = useMemo<Playback>(
    () => ({
      ...player,
      shuffle,
      repeat,
      canShuffle: queue.length > 1,
      canNext: cursor < queue.length - 1 || (repeat === "all" && queue.length > 1),
      canPrevious: cursor > 0 || (repeat === "all" && queue.length > 1),
    }),
    [player, shuffle, repeat, queue.length, cursor],
  );
  const onControl = useEffectEvent(runControl);
  useEffect(() => {
    if (!playTab) {
      removeYoutubePlayer(org, owner.current);
      return;
    }
    publishYoutubePlayer(org, {
      owner: owner.current,
      player: displayedPlayer,
      accountName: profiles.find((p) => p.id === profile)?.name || "",
      canPlay: nativeWorkspace,
      busy: false,
      control: (action) => onControl(action),
    });
  }, [org, playTab, displayedPlayer, profile, profiles]);
  useEffect(() => () => removeYoutubePlayer(org, owner.current), [org]);
  const receive = (targetOrg = org) => {
    const request = takeYoutube(targetOrg);
    if (!request) return;
    if (request.action === "search") {
      const query = request.query || "";
      setSearch(query);
      const saved = playlists.find((p) => p.name.toLowerCase() === query.toLowerCase());
      if (saved) void openList(saved);
      else void searchTracks(query);
    } else if (request.action !== "open") runControl(request.action);
  };
  const onRequest = useEffectEvent((targetOrg: string) => receive(targetOrg));
  useEffect(() => {
    if (active && ready) onRequest(org);
  }, [active, ready, org]);
  signals.addonRequest.useOn((key) => {
    if (key === ADDON_KEY) receive();
  }, active && ready);
  async function addProfile() {
    const row = { id: crypto.randomUUID(), name: accountName.trim() };
    if (!row.name) return;
    if (await saveRow(profileKey, row, null)) {
      setProfiles((old) => [...old, row]);
      setProfile(row.id);
      setShowBrowser(true);
      setSeed({
        org: `yt:${encodeURIComponent(org === "all" ? "personal" : org)}:${encodeURIComponent(row.id)}`,
        url: "https://www.youtube.com/",
        nonce: Date.now(),
      });
      setAccountName("");
    }
  }
  async function addPlaylist() {
    await attempt(
      async () => {
        let target: string | undefined;
        if (url.trim()) {
          const parsed = new URL(url);
          if (
            parsed.protocol !== "https:" ||
            parsed.username ||
            parsed.password ||
            !["www.youtube.com", "youtube.com", "music.youtube.com"].includes(parsed.hostname) ||
            !parsed.searchParams.get("list")
          )
            throw new Error("YouTube 재생목록 주소를 확인해 주세요.");
          target = parsed.href;
        }
        const row: Playlist = {
          id: crypto.randomUUID(),
          name: name.trim() || "재생목록",
          createdAt: new Date().toISOString(),
          ...(target ? { url: target } : { tracks: [] }),
        };
        if (await saveRow(playlistKey, row, null)) {
          setName("");
          setUrl("");
          setAddingPlaylist(false);
          setSelectedList(row.id);
          setAddTo(row.id);
          setResults([]);
          setCatalog(null);
          setLoading(false);
        }
      },
      (e) => {
        setError(errorMessage(e, "유튜브 작업을 마치지 못했어요."));
      },
    );
  }
  async function addTrack(track: YoutubeTrack) {
    const p = playlists.find((p) => p.id === addTo);
    if (!p || !p.tracks) return;
    if (p.tracks.some((t) => t.id === track.id)) return;
    await saveRow(
      p.shared ? "youtube-playlists-shared" : playlistKey,
      { ...p, tracks: [...p.tracks, track] },
      p,
    );
  }
  const onAutoOpen = useEffectEvent((latest: Playlist) => {
    setAddTo(latest.tracks ? latest.id : "");
    void openList(latest);
  });
  useEffect(() => {
    if (
      !ready ||
      !profile ||
      loadedOrg.current !== org ||
      selectedList ||
      catalog ||
      search.trim() ||
      !playlists.length
    )
      return;
    const latest = [...playlists]
      .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""))
      .at(-1);
    if (latest) onAutoOpen(latest);
  }, [ready, profile, playlists, selectedList, catalog, search, org]);
  const playing = playingList && playTab ? playlists.find((p) => p.id === playingList) : undefined;
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (active && playing) {
      setAddTo(playing.tracks ? playing.id : "");
      const read = playing.url ? catalogs.get(`${space}:${playing.url}`) : undefined;
      if (playing.tracks) showList(playing);
      else if (read && playing.url && playing.id !== selectedList) {
        setSelectedList(playing.id);
        setError("");
        setResults(read.items);
        setLoading(false);
        setCatalog({ id: "cached", label: playing.name, url: playing.url });
      }
    }
  }
  const chosen = playlists.find((p) => p.id === selectedList);
  const shown = chosen?.tracks || results;
  async function removeTrack(track: YoutubeTrack) {
    if (!chosen?.tracks) return;
    await saveRow(
      chosen.shared ? "youtube-playlists-shared" : playlistKey,
      { ...chosen, tracks: chosen.tracks.filter((t) => t.id !== track.id) },
      chosen,
    );
  }
  const playShown = (id: string) => start(shown, id);
  function renderTrackList() {
    if (loading) return <output>곡을 찾는 중…</output>;
    if (!shown.length) return <p className="youtube-empty">검색한 곡을 이 목록에 추가해 주세요.</p>;
    const targetTracks = playlists.find((p) => p.id === addTo)?.tracks;
    return (
      <>
        {!chosen?.tracks && (
          <Select
            label="곡을 추가할 재생목록"
            value={addTo}
            onValueChange={setAddTo}
            options={[
              { value: "", label: "추가할 티투이 재생목록 선택" },
              ...playlists.filter((p) => p.tracks).map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        )}
        <div className="youtube-track-list">
          {shown.map((track) => {
            const saved = targetTracks?.some((t) => t.id === track.id);
            const canAdd = !busy && !!addTo && !saved;
            const current = player.ready && player.videoId === track.id;
            return (
              <div
                className="youtube-result-row"
                data-current={current || undefined}
                key={track.id}
              >
                <TrackPlayItem track={track} current={!!current} onPlay={playShown}>
                  <img src={track.thumbnail} alt="" />
                  <span>
                    <strong>{track.title}</strong>
                    {current && (
                      <span className="youtube-current-track">
                        {player.paused ? <Pause size={12} /> : <AudioLines size={12} />}{" "}
                        {playbackLabel(player)}
                      </span>
                    )}
                  </span>
                </TrackPlayItem>
                {chosen?.tracks ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${track.title} 목록에서 제거`}
                    disabled={busy}
                    onClick={() => void removeTrack(track)}
                  >
                    <Trash2 size={14} />
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={saved ? `${track.title} 추가됨` : `${track.title} 목록에 추가`}
                    disabled={!canAdd}
                    onClick={() => void addTrack(track)}
                  >
                    {saved ? <Check size={14} /> : <Plus size={14} />}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </>
    );
  }
  const shouldShowResults = active && (loading || catalog || chosen);
  const resultsSection = shouldShowResults && (
    <section className="youtube-section youtube-results">
      <div className="youtube-section-heading">
        <h3>
          {chosen?.name || catalog?.label || "검색 결과"}
          {shown.length ? ` · ${shown.length}곡` : ""}
        </h3>
      </div>
      {renderTrackList()}
    </section>
  );
  if (org === "all")
    return (
      <div className="tool-pane">
        <h2>YouTube</h2>
        <p>재생할 계정 태그를 선택해 주세요.</p>
      </div>
    );
  return (
    <div className="youtube-panel">
      <div className="tool-pane">
        {active && (
          <div className="youtube-account-playlist-row">
            {accountTag || <span />}
            <Select
              compact
              label="재생목록"
              value={selectedList}
              disabled={!profile}
              onOpenChange={setMenuOpen}
              onValueChange={(id) => {
                if (id === "__create__") {
                  setAddingPlaylist(true);
                  return;
                }
                const p = playlists.find((p) => p.id === id);
                if (p) {
                  setAddTo(p.tracks ? p.id : "");
                  void openList(p);
                }
              }}
              options={[
                { value: "", label: "재생목록 선택" },
                ...playlists.map((p) => ({ value: p.id, label: p.name })),
                { value: "__create__", label: "새 재생목록", icon: <Plus size={14} /> },
              ]}
            />
          </div>
        )}
        {active && (
          <div className="youtube-panel-heading">
            <strong>{settingsOpen ? "YouTube 설정" : "YouTube"}</strong>
            <div className="youtube-heading-actions">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={showBrowser ? "영상 화면 접기" : "영상 화면 펼치기"}
                aria-pressed={showBrowser}
                disabled={!profile}
                onClick={() => {
                  setShowBrowser((v) => !v);
                  if (!showBrowser && playTab)
                    setSeed({ id: playTab.id, org: space, url: playTab.url, nonce: Date.now() });
                  else if (!tab) void navigate("https://www.youtube.com/", "login");
                }}
              >
                {showBrowser ? <MonitorOff size={16} /> : <MonitorPlay size={16} />}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={settingsOpen ? "플레이어로 돌아가기" : "YouTube 설정"}
                onClick={() => setSettingsOpen((v) => !v)}
              >
                {settingsOpen ? <ArrowLeft size={16} /> : <Settings2 size={16} />}
              </Button>
            </div>
          </div>
        )}
        <div
          className={`youtube-playback-dock${showBrowser && !settingsOpen ? " youtube-playback-dock--video" : ""}`}
        >
          {profile && (
            <div
              className={
                showBrowser
                  ? `youtube-browser-visible${embedded ? " youtube-video-embed" : ""}`
                  : "youtube-browser-background"
              }
              aria-hidden={!showBrowser}
              inert={!showBrowser}
            >
              <BrowserWorkspace
                key={space}
                org={space}
                active={active}
                suspended={menuOpen}
                background={!showBrowser}
                seed={seed}
                onSelection={select}
              />
            </div>
          )}
          {active && !settingsOpen && (
            <YoutubePlayerControls
              player={displayedPlayer}
              accountName={profiles.find((p) => p.id === profile)?.name || ""}
              canPlay={!!playTab && nativeWorkspace}
              onControl={runControl}
            />
          )}
        </div>
        {active && !settingsOpen && (
          <>
            <form
              className="youtube-search"
              onSubmit={(e) => {
                e.preventDefault();
                void searchTracks(search);
              }}
            >
              <Input
                bare
                aria-label="YouTube 검색"
                placeholder="듣고 싶은 음악 검색"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="곡 검색"
                disabled={!profile || !search.trim() || loading}
              >
                <Search size={16} />
              </Button>
            </form>
            {!chosen && resultsSection}
            <section className="youtube-playlist-create">
              {addingPlaylist && (
                <div className="youtube-inline-add">
                  <form
                    className="youtube-form youtube-playlist-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void addPlaylist();
                    }}
                  >
                    <Input
                      aria-label="재생목록 이름"
                      maxLength={120}
                      placeholder="새 재생목록 이름"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <details>
                      <summary>YouTube 재생목록 주소로 가져오기</summary>
                      <Input
                        aria-label="YouTube 재생목록 URL"
                        placeholder="YouTube 재생목록 주소"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                      />
                    </details>
                    <p className="youtube-empty">직접 만든 목록은 티투이에 저장돼요.</p>
                    <div className="youtube-form-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setAddingPlaylist(false)}
                      >
                        취소
                      </Button>
                      <Button
                        variant="outline"
                        disabled={!ready || busy || (!name.trim() && !url.trim())}
                      >
                        만들기
                      </Button>
                    </div>
                  </form>
                </div>
              )}
              {!profiles.length && (
                <Button variant="outline" onClick={() => setSettingsOpen(true)}>
                  계정 연결
                </Button>
              )}
            </section>
            {chosen && resultsSection}
            {!!queue.length && (
              <details className="youtube-up-next">
                <summary>재생 순서 · {queue.length - cursor}곡</summary>
                {queue.slice(cursor).map((t, i) => (
                  <MenuButton
                    key={t.id}
                    onClick={() => {
                      setCursor(cursor + i);
                      void playTrack(t);
                    }}
                  >
                    {i === 0 ? "재생 중 · " : `${i + 1}. `}
                    {t.title}
                  </MenuButton>
                ))}
              </details>
            )}
          </>
        )}
        {active && settingsOpen && (
          <div className="youtube-settings">
            <section className="youtube-section">
              <h3>계정</h3>
              <Select
                label="YouTube 계정"
                value={profile}
                onValueChange={(id) => {
                  void control("pause");
                  setProfile(id);
                  setTab(null);
                  setPlayTab(null);
                  playingId.current = "";
                  catalogId.current = "";
                  setQueue([]);
                  setCatalog(null);
                  setResults([]);
                  setLoading(false);
                  setPlayRequest(null);
                  setPlayer({ ready: false });
                  setSeed({
                    org: `yt:${encodeURIComponent(org === "all" ? "personal" : org)}:${encodeURIComponent(id)}`,
                    url: "https://www.youtube.com/",
                    nonce: Date.now(),
                  });
                }}
                options={profiles.map((p) => ({
                  value: p.id,
                  label: `${p.name}${p.shared ? " · 공용" : ""}`,
                }))}
              />
              <Button
                variant="outline"
                disabled={!profile}
                onClick={() => {
                  setShowBrowser(true);
                  void navigate("https://www.youtube.com/", "login");
                }}
              >
                <ExternalLink size={14} />
                YouTube에서 로그인
              </Button>
              <details className="youtube-add-account">
                <summary>계정 추가</summary>
                <form
                  className="youtube-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addProfile();
                  }}
                >
                  <Input
                    aria-label="YouTube 계정 이름"
                    maxLength={80}
                    placeholder="계정 이름"
                    value={accountName}
                    onChange={(e) => setAccountName(e.target.value)}
                  />
                  <Button variant="outline" disabled={!ready || busy || !accountName.trim()}>
                    추가
                  </Button>
                </form>
              </details>
            </section>
            <section className="youtube-section">
              <h3>재생목록 관리</h3>
              {playlists.map((p) => (
                <div className="youtube-playlist-row" key={p.id}>
                  <span>{p.name}</span>
                  {p.shared ? (
                    <small>공용</small>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${p.name} 목록 삭제`}
                      disabled={busy}
                      onClick={() => setDeleting(p)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  )}
                </div>
              ))}
              {deleting && (
                <div className="youtube-delete-confirm" role="alert">
                  <p>티투이에 저장한 목록을 삭제할까요? YouTube 원본은 유지돼요.</p>
                  <div>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void saveRow(playlistKey, null, deleting).then((ok) => {
                          if (ok) setDeleting(null);
                        })
                      }
                    >
                      삭제
                    </Button>
                    <Button variant="ghost" onClick={() => setDeleting(null)}>
                      취소
                    </Button>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
        {active && (error || player.error) && <ErrorLine>{error || player.error}</ErrorLine>}
      </div>
    </div>
  );
}
