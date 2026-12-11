import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { useDocumentEvent, useVisibleInterval, useWindowEvent } from "@/lib/use-event";
import { call as invoke } from "@/lib/workspace";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { type DeviceAppearance, deviceLayout, framePoint } from "@agent-kit/mobile-view";
import { ArrowLeft, Download, Hand, Home, RefreshCw, Unplug } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import "./simulator-panel.css";

type Geometry = { width: number; height: number; revision: number };
type Session = {
  id: string;
  platform: string;
  epoch: number;
  owner: "human" | "agent" | null;
  state: string;
  geometry: Geometry | null;
  capabilities: Record<string, boolean>;
};
type Device = {
  id?: string;
  name?: string;
  platform: string;
  state?: string;
  unavailable?: boolean;
  message?: string;
};
type Delivery = { delivery: string; error?: { message: string } };
export function SimulatorPanel({ scope, active }: { scope: string; active: boolean }) {
  const sid = scope.split(":").at(-1) || "";
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [appId, setAppId] = useState("");
  const [apps, setApps] = useState<{ id: string; name?: string }[]>([]);
  const [appearance, setAppearance] = useState<DeviceAppearance | null>(null);
  const [frameError, setFrameError] = useState("");
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(session);
  const chain = useRef(Promise.resolve());
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const generation = useRef(0);
  const pendingMove = useRef<{ args: Record<string, unknown>; generation: number } | null>(null);
  const local = nativeWorkspace && !remoteWorkspace;
  const rpc = useCallback(
    <T,>(operation: string, input: Record<string, unknown> = {}) =>
      invoke<T>("mobile_request", { sessionId: sid, operation, input }),
    [sid],
  );
  const refresh = useCallback(async () => {
    await attempt(
      async () => {
        setDevices(await rpc<Device[]>("list"));
        setSession((await rpc<Session[]>("status"))[0] || null);
        setError("");
      },
      (e) => {
        setError(errorMessage(e, "시뮬레이터 작업을 마치지 못했어요."));
      },
    );
  }, [rpc]);
  const sessionId = session?.id;
  const shown = `${sid}\n${active}\n${local}`;
  const [shownFor, setShownFor] = useState(shown);
  if (shownFor !== shown) {
    setShownFor(shown);
    setSession(null);
    setError("");
    setFrameError("");
    setAppearance(null);
  }
  const framed = `${sid}\n${active}\n${sessionId}`;
  const [framedFor, setFramedFor] = useState(framed);
  if (framedFor !== framed) {
    setFramedFor(framed);
    setAppearance(null);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    generation.current++;
    if (active && local) void refresh();
  }, [sid, active, local, refresh]);
  const shownNow = useRef(shown);
  useLayoutEffect(() => {
    current.current = session;
    shownNow.current = shown;
  });
  useVisibleInterval(
    () => {
      const at = shown;
      const live = () => shownNow.current === at;
      void rpc<Session[]>("status")
        .then((rows) => {
          if (live()) setSession(rows[0] || null);
        })
        .catch((e) => {
          if (live()) setError(errorMessage(e, "시뮬레이터 화면을 불러오지 못했어요."));
        });
    },
    1500,
    { on: active && local },
  );
  useEffect(() => {
    if (!active || !sessionId || !local) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const id = sessionId;
    async function frame() {
      if (document.hidden) {
        if (live) timer = setTimeout(frame, 500);
        return;
      }
      await attempt(
        async () => {
          const bytes = await invoke<ArrayBuffer>("mobile_frame", { sessionId: sid, id });
          if (!live) return;
          const image = await createImageBitmap(new Blob([bytes]));
          if (!live) {
            image.close();
            return;
          }
          const c = canvas.current;
          if (c) {
            c.width = image.width;
            c.height = image.height;
            c.getContext("2d")?.drawImage(image, 0, 0);
          }
          image.close();
          setFrameError("");
        },
        (e) => {
          if (live) setFrameError(errorMessage(e, "시뮬레이터 화면을 불러오지 못했어요."));
        },
      );
      if (live) timer = setTimeout(frame, 100);
    }
    void frame();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sid, active, sessionId, local]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!active || session?.owner !== "human") return;
    const timer = setInterval(() => {
      const s = current.current;
      if (s) ignoreOptional(rpc("heartbeat", { id: s.id, epoch: s.epoch }));
    }, 2000);
    return () => clearInterval(timer);
  }, [sid, active, session?.owner, rpc]);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    void rpc<{ id: string; name?: string }[]>("request", { id: sessionId, action: "apps" })
      .then((next) => {
        if (live) setApps(next);
      })
      .catch(() => {
        if (live) setApps([]);
      });
    return () => {
      live = false;
    };
  }, [sessionId, rpc]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!active || !sessionId) return;
    let live = true;
    ignoreOptional(
      rpc<DeviceAppearance | null>("request", { id: sessionId, action: "appearance" }).then((v) => {
        if (live) setAppearance(v);
      }),
    );
    return () => {
      live = false;
    };
  }, [sid, active, sessionId, rpc]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setStageSize({
          width: Math.max(0, entry.contentRect.width - 24),
          height: Math.max(0, entry.contentRect.height - 24),
        });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [sessionId]);
  const layout = deviceLayout(appearance, stageSize, session?.geometry || null);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    await attempt(
      async () => {
        await fn();
        setError("");
      },
      (e) => {
        setError(errorMessage(e, "시뮬레이터 작업을 마치지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function connect() {
    const d = devices.find((d) => `${d.platform}:${d.id}` === selected);
    if (!d) return;
    const s = await rpc<Session>("connect", { platform: d.platform, deviceId: d.id });
    setSession(
      s.owner === "human"
        ? s
        : await rpc<Session>("claim", { id: s.id, owner: "human", epoch: s.epoch }),
    );
  }
  async function claim(owner: "human" | "agent") {
    const s = current.current;
    if (!s) return;
    generation.current++;
    pointer.current = null;
    setSession(await rpc<Session>("claim", { id: s.id, owner, epoch: s.epoch }));
  }
  const act = useCallback(
    (args: Record<string, unknown>) => {
      const s = current.current;
      if (!s || s.owner !== "human") return;
      const g = generation.current;
      const moving = args.action === "touch" && args.phase === "move";
      if (moving && pendingMove.current?.generation === g) {
        pendingMove.current.args = args;
        return;
      }
      const queued = { args, generation: g };
      pendingMove.current = moving ? queued : null;
      chain.current = chain.current
        .then(async () => {
          if (pendingMove.current === queued) pendingMove.current = null;
          if (g !== generation.current) return;
          const r = await rpc<Delivery>("request", {
            ...queued.args,
            id: s.id,
            epoch: s.epoch,
            geometryRevision: s.geometry?.revision,
            requestId: crypto.randomUUID(),
          });
          if (r.delivery !== "completed")
            throw Error(r.error?.message || "입력 결과를 확인해 주세요.");
        })
        .catch((e) => {
          setError(errorMessage(e, "시뮬레이터 작업을 마치지 못했어요."));
        });
    },
    [rpc],
  );
  const cancelTouch = useCallback(() => {
    if (pointer.current) act({ action: "touch", phase: "cancel", ...pointer.current });
    pointer.current = null;
  }, [act]);
  useWindowEvent("blur", cancelTouch);
  useDocumentEvent("visibilitychange", () => {
    if (document.hidden) cancelTouch();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => cancelTouch, [sid, active, cancelTouch]);

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    return framePoint(
      e.currentTarget.getBoundingClientRect(),
      e.currentTarget.width,
      e.currentTarget.height,
      e.clientX,
      e.clientY,
    );
  }
  if (!local)
    return <p className="simulator-message">시뮬레이터는 Mac 티투이에서 사용할 수 있어요.</p>;
  return (
    <section className="simulator-panel" aria-label="시뮬레이터">
      <div className="simulator-toolbar">
        <Select
          label="기기"
          value={selected}
          onValueChange={setSelected}
          disabled={busy || !!session}
          options={[
            { value: "", label: "기기를 선택하세요" },
            ...devices
              .filter((d) => d.id)
              .map((d) => ({
                value: `${d.platform}:${d.id}`,
                label: `${d.platform === "ios" ? "iOS" : "Android"} · ${d.name}`,
              })),
          ]}
        />
        <Button
          variant="outline"
          size="icon"
          aria-label="기기 새로고침"
          onClick={() => void refresh()}
          disabled={busy}
        >
          <RefreshCw size={16} />
        </Button>
        {!session && (
          <Button variant="outline" disabled={busy || !selected} onClick={() => void run(connect)}>
            연결
          </Button>
        )}
      </div>
      {devices
        .filter((d) => d.unavailable)
        .map((d) => (
          <p className="simulator-message" key={d.platform}>
            {d.platform}: 개발 환경 준비가 필요해요.
          </p>
        ))}
      {session && (
        <>
          <div className="simulator-toolbar">
            <span>
              {session.owner === "agent"
                ? "티투이가 조작 중"
                : session.owner === "human"
                  ? "내가 조작 중"
                  : "제어권 대기"}
            </span>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void run(() => claim(session.owner === "human" ? "agent" : "human"))}
            >
              <Hand size={16} />
              {session.owner === "human" ? "티투이에게 맡기기" : "직접 조작"}
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label="기기 연결 해제"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  generation.current++;
                  await rpc("disconnect", { id: session.id });
                  setSession(null);
                })
              }
            >
              <Unplug size={16} />
            </Button>
          </div>
          {session.owner === "agent" && (
            <p className="simulator-message">
              대화에서 이 기기로 할 작업을 요청하세요. 직접 조작으로 언제든 돌아올 수 있어요.
            </p>
          )}
          <div ref={stage} className="simulator-stage">
            <div
              className={layout ? "simulator-device" : "simulator-plain"}
              style={layout ? { width: layout.width, height: layout.height } : undefined}
            >
              {layout && appearance && (
                <img
                  className="simulator-device-exterior"
                  src={appearance.image}
                  alt=""
                  draggable={false}
                />
              )}
              <div className="simulator-display" style={layout ? layout.screen : undefined}>
                <canvas
                  ref={canvas}
                  tabIndex={session.owner === "human" ? 0 : -1}
                  aria-label="기기 화면"
                  onPointerDown={(e) => {
                    if (current.current?.owner !== "human") return;
                    e.currentTarget.focus();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    pointer.current = point(e);
                    if (pointer.current)
                      act({ action: "touch", phase: "down", ...pointer.current });
                  }}
                  onPointerMove={(e) => {
                    if (!pointer.current) return;
                    const p = point(e);
                    if (p) {
                      pointer.current = p;
                      act({ action: "touch", phase: "move", ...p });
                    }
                  }}
                  onPointerUp={(e) => {
                    if (!pointer.current) return;
                    act({ action: "touch", phase: "up", ...(point(e) || pointer.current) });
                    pointer.current = null;
                  }}
                  onPointerCancel={() => {
                    if (pointer.current)
                      act({ action: "touch", phase: "cancel", ...pointer.current });
                    pointer.current = null;
                  }}
                  onKeyDown={(e) => {
                    if (session.owner !== "human" || e.metaKey || e.ctrlKey) return;
                    if (
                      [
                        "Enter",
                        "Backspace",
                        "Tab",
                        "Escape",
                        "ArrowLeft",
                        "ArrowRight",
                        "ArrowUp",
                        "ArrowDown",
                      ].includes(e.key)
                    ) {
                      e.preventDefault();
                      act({ action: "key", key: e.key });
                    }
                  }}
                />
              </div>
            </div>
          </div>
          <div className="simulator-toolbar">
            <Button
              variant="outline"
              size="icon"
              title="홈"
              aria-label="홈"
              disabled={session.owner !== "human"}
              onClick={() => act({ action: "home" })}
            >
              <Home size={17} />
            </Button>
            {session.platform === "android" && (
              <Button
                variant="outline"
                size="icon"
                aria-label="뒤로"
                disabled={session.owner !== "human"}
                onClick={() => act({ action: "back" })}
              >
                <ArrowLeft size={17} />
              </Button>
            )}
            <Button
              variant="outline"
              size="icon"
              aria-label="화면 저장"
              onClick={() =>
                canvas.current?.toBlob((b) => {
                  if (!b) return;
                  const url = URL.createObjectURL(b);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "simulator.png";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 5000);
                })
              }
            >
              <Download size={17} />
            </Button>
          </div>
          <form
            className="simulator-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              act({ action: "text", text });
              setText("");
            }}
          >
            <Input
              aria-label="기기에 입력할 글"
              placeholder="한글·영문 입력"
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={session.owner !== "human"}
              maxLength={2000}
            />
            <Button variant="outline" disabled={session.owner !== "human" || !text}>
              입력
            </Button>
          </form>
          <form
            className="simulator-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              act({ action: "launch", appId });
            }}
          >
            <Select
              label="실행할 앱"
              value={appId}
              onValueChange={setAppId}
              disabled={session.owner !== "human"}
              options={[
                { value: "", label: "설치된 앱 선택" },
                ...apps.map((a) => ({ value: a.id, label: a.name || a.id })),
              ]}
            />
            <Button variant="outline" disabled={session.owner !== "human" || !appId}>
              앱 실행
            </Button>
          </form>
        </>
      )}
      {busy && <p className="simulator-message">기기를 준비하고 있어요…</p>}
      {(error || frameError) && (
        <p role="alert" className="simulator-error">
          {error || frameError}
        </p>
      )}
    </section>
  );
}
