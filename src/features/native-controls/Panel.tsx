import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import manifest from "../../../addons/native-controls/artifact.json";
import panel from "../../../addons/native-controls/panels/native.json";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";

import { reviewedAddon } from "../artifacts/reviewed";
import { useText } from "../organizations/language";
export const isNativeControls = reviewedAddon(manifest, { "panels/native.json": panel });
type Discovery = { trusted: boolean; apps: { id: string; name: string }[] };
type View = { ticket: string; window: string; controls: { id: string; label: string }[] };
export function NativeControls() {
  const t = useText();
  const [apps, found] = useState<Discovery | null>(null);
  const [target, choose] = useState("");
  const [view, show] = useState<View | null>(null);
  const [pending, review] = useState<View["controls"][number] | null>(null);
  const [notice, say] = useState("");
  const [busy, working] = useState(false);
  async function run(f: () => Promise<void>) {
    if (busy) return;
    working(true);
    say("");
    await attempt(
      f,
      (e) => say(String(e)),
      () => working(false),
    );
  }
  async function load() {
    const data = await invoke<Discovery>("native_control", { action: { op: "apps" } });
    found(data);
    choose(data.apps[0]?.id ?? "");
    show(null);
    review(null);
  }
  return (
    <div>
      <Button disabled={busy} onClick={() => void run(load)}>
        {t("Find supported Mac apps", "지원하는 맥 앱 찾기")}
      </Button>
      {apps && !apps.trusted && (
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await invoke("native_control", { action: { op: "permission" } });
              await load();
            })
          }
        >
          {t("Request Accessibility permission", "손쉬운 사용 권한 요청")}
        </Button>
      )}
      {apps?.trusted && !apps.apps.length && (
        <p>
          {t(
            "Open Calculator, Clock, Music, Reminders, TextEdit, Freeform or Preview.",
            "계산기·시계·음악·미리 알림·텍스트 편집기·Freeform·미리보기를 열어 주세요.",
          )}
        </p>
      )}
      {apps?.trusted && apps.apps.length > 0 && (
        <>
          <Label>
            {t("Mac app", "맥 앱")}
            <Select
              disabled={busy}
              value={target}
              onChange={(e) => {
                choose(e.target.value);
                show(null);
                review(null);
              }}
            >
              {apps.apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Label>
          <Button
            disabled={busy || !target}
            onClick={() =>
              void run(async () => {
                review(null);
                show(
                  await invoke<View>("native_control", {
                    action: { op: "inspect", bundle: target },
                  }),
                );
              })
            }
          >
            {t("Inspect window", "창 읽기")}
          </Button>
        </>
      )}
      {view && (
        <section>
          <h3>{view.window}</h3>
          {view.controls.map((b) => (
            <Button key={b.id} variant="outline" disabled={busy} onClick={() => review(b)}>
              {t(`Review press · ${b.label}`, `누르기 검토 · ${b.label}`)}
            </Button>
          ))}
        </section>
      )}
      {view && pending && (
        <fieldset>
          <legend>
            {view.window} · {pending.label}
          </legend>
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await attempt(
                  async () => {
                    await invoke("native_control", {
                      action: {
                        op: "press",
                        ticket: view.ticket,
                        control: pending.id,
                        confirmed: true,
                      },
                    });
                    say(t("Control pressed", "버튼을 눌렀어요"));
                  },
                  undefined,
                  async () => {
                    show(null);
                    review(null);
                  },
                );
              })
            }
          >
            {t("Confirm press", "누르기 승인")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => review(null)}>
            {t("Cancel", "취소")}
          </Button>
        </fieldset>
      )}
      {notice && <output>{notice}</output>}
    </div>
  );
}
