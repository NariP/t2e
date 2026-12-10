import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { useDirectory } from "../organizations/store";

export const isSimulator = (item: Artifact) =>
  item.origin === "local:bundled/simulator" &&
  item.bundle.manifest.packageId === "e8d69ec3-0638-4608-a8bd-8ffd89a2d6a2";
type Device = {
  id: string;
  name: string;
  platform: string;
  unavailable?: boolean;
  message?: string;
};
type Session = {
  id: string;
  deviceId: string;
  epoch: number;
  owner: "human" | "agent" | null;
  grant?: string;
  client?: string;
};
const call = <T,>(request: Record<string, unknown>) => invoke<T>("simulator_control", { request });

export function SimulatorPanel() {
  const { directory } = useDirectory();
  const [chosen, choose] = useState("");
  if (!directory) return null;
  const org =
    directory.current ?? (directory.organizations.some((item) => item.id === chosen) ? chosen : "");
  return (
    <>
      {!directory.current && (
        <>
          <Label htmlFor="sim-org">Working organization</Label>
          <Select id="sim-org" value={org} onChange={(e) => choose(e.target.value)}>
            <option value="">Choose an organization</option>
            {directory.organizations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </>
      )}
      {org && <Controls key={org} scope={org} />}
    </>
  );
}

function Controls({ scope }: { scope: string }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, select] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [frame, setFrame] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    call<Session[]>({ action: "sessions", scope })
      .then((values) => {
        if (live.current) setSession(values[0] ?? null);
      })
      .catch((e) => {
        if (live.current) setError(String(e));
      });
    return () => {
      live.current = false;
    };
  }, [scope]);
  const id = session?.id;
  useEffect(() => {
    if (!id) {
      setFrame("");
      return;
    }
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!document.hidden) {
        try {
          const reply = await call<{ src: string }>({ action: "frame", scope, id });
          if (!done) setFrame(reply.src);
        } catch (e) {
          if (!done) setError(String(e));
        }
      }
      if (!done) timer = setTimeout(read, 650);
    }
    void read();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [scope, id]);
  async function perform(work: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        active.current = false;
        if (live.current) setBusy(false);
      },
    );
  }
  async function action(name: string, extra: Record<string, unknown> = {}) {
    if (!session) return;
    const result = await call<{ delivery: string; error?: { message: string } }>({
      action: name,
      id: session.id,
      scope,
      epoch: session.epoch,
      requestId: crypto.randomUUID(),
      ...extra,
    });
    if (result.delivery !== "completed") throw new Error(result.error?.message ?? result.delivery);
  }
  const human = !!session && session.owner === "human";
  return (
    <section aria-label="Simulator controls">
      {!session && (
        <>
          <Button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const found = await call<Device[]>({ scope, action: "list" });
                setDevices(found);
                setLoaded(true);
                const first = found.find((d) => !d.unavailable);
                select(first ? `${first.platform}:${first.id}` : "");
              })
            }
          >
            Find devices
          </Button>
          {loaded && !devices.some((d) => !d.unavailable) && (
            <p>
              Start an Android virtual device or create an iOS Simulator in Xcode, then refresh.
            </p>
          )}
          {devices
            .filter((d) => d.unavailable)
            .map((d) => (
              <p key={d.platform}>
                {d.platform} · {d.message}
              </p>
            ))}
          {selected && (
            <>
              <Label htmlFor="sim-device">Device</Label>
              <Select id="sim-device" value={selected} onChange={(e) => select(e.target.value)}>
                {devices
                  .filter((d) => !d.unavailable)
                  .map((d) => (
                    <option key={d.platform + d.id} value={`${d.platform}:${d.id}`}>
                      {d.name} · {d.platform}
                    </option>
                  ))}
              </Select>
              <Button
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const device = devices.find((d) => `${d.platform}:${d.id}` === selected);
                    if (device)
                      setSession(
                        await call<Session>({
                          action: "connect",
                          scope,
                          deviceId: device.id,
                          platform: device.platform,
                        }),
                      );
                  })
                }
              >
                Connect device
              </Button>
            </>
          )}
        </>
      )}
      {session && (
        <>
          <p>
            {session.deviceId} · {session.owner === "agent" ? "Agent control" : "Manual control"}
          </p>
          {frame && (
            <Button
              variant="ghost"
              aria-label="Tap simulator screen"
              disabled={!human || busy}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                if (e.detail === 0 || !box.width || !box.height) return;
                void perform(() =>
                  action("tap", {
                    x: (e.clientX - box.left) / box.width,
                    y: (e.clientY - box.top) / box.height,
                  }),
                );
              }}
              style={{ padding: 0, border: 0, maxWidth: "100%" }}
            >
              <img
                style={{ maxWidth: "100%", maxHeight: "52vh", display: "block" }}
                alt="Simulator display"
                src={frame}
              />
            </Button>
          )}
          {human && (
            <div>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void perform(() => action("home"))}
              >
                Home
              </Button>
              <Label htmlFor="sim-text">Device text</Label>
              <Input id="sim-text" value={message} onChange={(e) => setMessage(e.target.value)} />
              <Button
                disabled={busy || !message}
                onClick={() =>
                  void perform(async () => {
                    await action("text", { text: message });
                    setMessage("");
                  })
                }
              >
                Send text
              </Button>
            </div>
          )}
          <Button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                setSession(
                  await call<Session>({
                    action: session.owner === "agent" ? "takeBack" : "handoff",
                    id: session.id,
                    scope,
                    epoch: session.epoch,
                  }),
                );
              })
            }
          >
            {session.owner === "agent" ? "Take back control" : "Hand control to agent"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await call({ action: "disconnect", scope, id: session.id });
                setSession(null);
              })
            }
          >
            Disconnect
          </Button>
          {session.grant && session.client && (
            <div>
              <p>
                Give this local command to your agent. Send an action as JSON on standard input.
                Taking back control revokes the grant.
              </p>
              <code>{`node ${JSON.stringify(session.client)} ${JSON.stringify(session.grant)}`}</code>
              <pre>{'{"action":"frame"}'}</pre>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
