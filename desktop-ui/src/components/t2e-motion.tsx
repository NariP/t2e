import { useWorkspaceSelect } from "@/lib/bots";
import { ignoreOptional } from "@/lib/error-text";
import { visibleIn } from "@/lib/orgs";
import { useWindowVisible } from "@/lib/use-event";
import { call } from "@/lib/workspace";
import { useYoutubePlayer } from "@/lib/youtube-player-state";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type Motion = "wave" | "talk" | "work" | "idle" | "dance";
const labels: Record<Motion, string> = {
  wave: "인사하는 티투이",
  talk: "브리핑하는 티투이",
  work: "일하는 티투이",
  idle: "기다리며 노는 티투이",
  dance: "음악에 맞춰 춤추는 티투이",
};
let greeted = false;

export function T2eMotion({ org, briefing = false }: { org: string; briefing?: boolean }) {
  const [greeting, setGreeting] = useState(!greeted);
  const [briefingActive, setBriefingActive] = useState(briefing);
  const [shown, setShown] = useState({ briefing, org });
  if (shown.briefing !== briefing || shown.org !== org) {
    setShown({ briefing, org });
    setBriefingActive(briefing);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    const timer = setTimeout(() => setBriefingActive(false), 12000);
    return () => clearTimeout(timer);
  }, [briefing, org]);
  const working = useWorkspaceSelect((data) => {
    const projects = new Set(data.projects.filter((p) => visibleIn(p.org, org)).map((p) => p.id));
    return data.sessions.some((s) => projects.has(s.projectId) && s.status === "running");
  }, Object.is);
  const music = useYoutubePlayer(org);
  const dancing = music?.player.ready && !music.player.paused;
  const [paused] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const visible = useWindowVisible();
  useEffect(() => {
    if (!greeting || paused || !visible) return;
    const timer = setTimeout(() => {
      greeted = true;
      setGreeting(false);
    }, 6583);
    return () => clearTimeout(timer);
  }, [greeting, paused, visible]);
  const motion: Motion = greeting
    ? "wave"
    : briefingActive
      ? "talk"
      : working
        ? "work"
        : dancing
          ? "dance"
          : "idle";
  useEffect(() => {
    if (isTauri()) ignoreOptional(call("desktop_pet_motion", { motion }));
  }, [motion]);
  return (
    <div className="t2e-motion">
      <img
        key={`${motion}-${paused}-${visible}`}
        src={`/brand/motion/t2e-${motion}-${paused || !visible ? "still" : "loop"}.webp`}
        width={120}
        height={120}
        alt={labels[motion]}
      />
    </div>
  );
}
