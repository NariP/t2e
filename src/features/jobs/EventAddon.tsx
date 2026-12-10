import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { worker, workerLocations, workerRun } from "./worker-client";
import type { Location } from "./worker-policy";
type Binding = { id: string; enabled: boolean; revision: number; topic: string };
export function EventAddon({
  item,
  organization,
  entry,
  ko,
}: { item: Artifact; organization: string; entry: string; ko: boolean }) {
  const t = (a: string, k: string) => (ko ? k : a);
  const [places, available] = useState<Location[]>([]);
  const [location, choose] = useState("mac");
  const [bindings, show] = useState<Binding[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState("");
  useEffect(() => {
    let live = true;
    void workerLocations(organization).then(
      (rows) => {
        if (live) available(rows);
      },
      (e) => {
        if (live) setError(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [organization]);
  useEffect(() => {
    let live = true;
    show([]);
    setLoaded("");
    void workerRun<{ addons: Binding[] }>(organization, location, { kind: "state" }).then(
      (v) => {
        if (live) {
          show(v.addons ?? []);
          setLoaded(location);
        }
      },
      (e) => {
        if (live) setError(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [organization, location]);
  const bound = bindings.find((b) => b.id === item.id && b.enabled);
  async function toggle() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (bound)
          await workerRun(organization, location, {
            kind: "addon",
            request: { op: "disable", addon: item.id },
          });
        else
          await worker({
            kind: "bindAddon",
            organization,
            location,
            addon: item.id,
            revision: item.revision,
            entry,
          });
        show(
          (await workerRun<{ addons: Binding[] }>(organization, location, { kind: "state" }))
            .addons,
        );
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <section>
      <h3>{t("Event handler", "이벤트 처리기")}</h3>
      <Label>
        {t("Add-on location", "애드온 실행 위치")}
        <Select disabled={busy} value={location} onChange={(e) => choose(e.target.value)}>
          {places
            .filter((p) => p.capabilities.journal)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </Select>
      </Label>
      <Button
        disabled={busy || loaded !== location || !places.some((p) => p.id === location)}
        onClick={toggle}
      >
        {bound
          ? t("Disable on this location", "이 위치에서 끄기")
          : t("Enable on this location", "이 위치에서 켜기")}
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
