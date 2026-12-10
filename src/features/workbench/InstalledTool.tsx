import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import ArtifactsPanel from "../artifacts/ArtifactsPanel";
import { library } from "../artifacts/client";
import { PolishPanel, isTextEditor } from "../creative/Polish";
import { CreativeStudio } from "../creative/Studio";
import { DeploymentsPanel, isDeployments } from "../deployments/Panel";
import { WeatherPanel } from "../desktop-addons/Weather";
import { isCreative, isWeather } from "../desktop-addons/bundles";
import { SimulatorPanel, isSimulator } from "../simulator/Panel";
import { YoutubeAddon, isYoutube } from "../youtube/Addon";
export const tools = {
  simulator: isSimulator,
  deployments: isDeployments,
  weather: isWeather,
  youtube: isYoutube,
  media: isCreative,
  create: isCreative,
  polish: isTextEditor,
};
export type ToolId = keyof typeof tools;
export function isInstalledTool(id: string): id is ToolId {
  return Object.hasOwn(tools, id);
}
export function InstalledTool({ id, ko }: { id: ToolId; ko: boolean }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [showLibrary, setLibrary] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => {
      void library.list(null).then(
        (items) => {
          if (live) setAvailable(items.some((item) => item.origin && tools[id](item)));
        },
        (e) => {
          if (live) setError(String(e));
        },
      );
    };
    load();
    window.addEventListener("t2e:addons", load);
    return () => {
      live = false;
      window.removeEventListener("t2e:addons", load);
    };
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (available === null) return <output>{ko ? "애드온 확인 중…" : "Checking add-on…"}</output>;
  if (!available)
    return (
      <>
        <p>
          {ko ? "이 패널을 열려면 애드온을 설치하세요." : "Install this add-on to open its panel."}
        </p>
        <Button onClick={() => setLibrary((v) => !v)}>
          {ko ? "제작물 열기" : "Browse library"}
        </Button>
        {showLibrary && <ArtifactsPanel ko={ko} />}
      </>
    );
  switch (id) {
    case "simulator":
      return <SimulatorPanel />;
    case "deployments":
      return <DeploymentsPanel />;
    case "weather":
      return <WeatherPanel />;
    case "youtube":
      return <YoutubeAddon visible />;
    case "polish":
      return <PolishPanel />;
    default:
      return <CreativeStudio />;
  }
}
