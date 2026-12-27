import { currentText } from "../../../desktop-ui/src/lib/translation.ts";
import { VIDEO_ONLY, controlScript } from "./page-scripts.ts";

const ACTIONS = [
  "play",
  "search_play",
  "pause",
  "previous",
  "next",
  "volume",
  "seek",
  "mute",
  "state",
  "repeat",
  "shuffle",
  "video_view",
  "catalog",
];
const EXCLUSIVE = ["play", "search_play", "next"];

export function pageRequest(action: string, value?: number) {
  const t = currentText();
  if (!ACTIONS.includes(action))
    throw new Error(t("This playback control is not supported.", "지원하지 않는 재생 제어입니다."));
  if (action === "volume" && !(Number.isFinite(value) && Number(value) >= 0 && Number(value) <= 1))
    throw new Error(t("The volume is out of range.", "음량 범위 오류"));
  if (action === "seek" && !(Number.isFinite(value) && Number(value) >= 0))
    throw new Error(t("The playback position is invalid.", "재생 위치 오류"));
  return {
    source: controlScript(t),
    input: {
      action,
      value: value ?? null,
      ...(action === "video_view" ? { videoOnly: VIDEO_ONLY } : {}),
    },
    exclusive: EXCLUSIVE.includes(action),
  };
}
