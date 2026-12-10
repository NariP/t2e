import { invoke } from "@tauri-apps/api/core";
import type { ArtifactReply } from "../artifacts/chat";
type App = { id: string; name: string };
export async function nativeAppChat(text: string): Promise<ArtifactReply | null> {
  const name =
    /^inspect (.+?) window[.!]?$/i.exec(text.trim())?.[1] ??
    /^(.+?)\s*창\s*(?:읽기|읽어\s*줘|확인해\s*줘)[.!]?$/.exec(text.trim())?.[1];
  if (!name) return null;
  const supported = await invoke<{ trusted: boolean; apps: App[] }>("native_control", {
    action: { op: "apps" },
  });
  const ko = /[가-힣]/.test(text);
  if (!supported.trusted)
    return {
      text: ko
        ? "맥 앱 제어 패널에서 손쉬운 사용을 허용하세요."
        : "Allow Accessibility in Mac app controls.",
    };
  const app = supported.apps.find((a) => a.name.toLowerCase() === name.trim().toLowerCase());
  if (!app)
    return {
      text: ko
        ? "지원하는 앱을 연 다음 창 이름을 알려 주세요."
        : "Open the supported app and try its name again.",
    };
  const snapshot = await invoke<{
    window: string;
    ticket: string;
    controls: { id: string; label: string }[];
  }>("native_control", { action: { op: "inspect", bundle: app.id } });
  return {
    text: [app.name, snapshot.window, ...snapshot.controls.map((c) => c.label)].join(" · "),
    keys: snapshot.controls,
    chooseKey: async (id) => {
      const button = snapshot.controls.find((c) => c.id === id);
      if (!button) throw Error("Choose a reviewed control");
      return {
        text: `${snapshot.window} · ${button.label}`,
        label: ko ? "누르기 승인" : "Confirm press",
        run: async () => {
          await invoke("native_control", {
            action: { op: "press", ticket: snapshot.ticket, control: id, confirmed: true },
          });
          return ko ? "버튼을 눌렀어요." : "Control pressed.";
        },
      };
    },
  };
}
