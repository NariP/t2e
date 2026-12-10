import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { PolishPanel, isTextEditor } from "../creative/Polish";
import { CreativeStudio } from "../creative/Studio";
import { DeploymentsPanel, isDeployments } from "../deployments/Panel";
import { PetControls } from "../desktop-addons/Pet";
import { WeatherPanel } from "../desktop-addons/Weather";
import { isCreative, isPet, isWeather } from "../desktop-addons/bundles";
import { NativeControls, isNativeControls } from "../native-controls/Panel";
import { SimulatorPanel, isSimulator } from "../simulator/Panel";
import { BillingPanel, isBilling } from "../usage/Billing";
import { YoutubeAddon, isYoutube } from "../youtube/Addon";
import { AddonActions } from "./AddonActions";
import { AddonFrame } from "./Preview";
import type { Artifact } from "./author";
import { library } from "./client";

export function AddonDock() {
  const [missing, setMissing] = useState("");
  const [openedYoutube, openYoutube] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [addons, setAddons] = useState<Artifact[]>([]);
  const [selected, setSelected] = useState<{ addon: string; panel: string } | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let generation = 0;
    function reload() {
      generation += 1;
      const seq = generation;
      void library.list(null).then(
        (items) => {
          if (seq === generation)
            setAddons(items.filter((item) => item.origin && item.bundle.manifest.kind === "addon"));
        },
        () => {
          if (seq === generation) setAddons([]);
        },
      );
    }
    reload();
    window.addEventListener("t2e:addons", reload);
    return () => {
      generation += 1;
      window.removeEventListener("t2e:addons", reload);
    };
  }, []);
  const installed = addons.find(isYoutube);
  const activate = (item: Artifact, panel: string) => {
    if (isYoutube(item)) openYoutube(true);
    setSelected({ addon: item.id, panel });
  };
  useEffect(() => {
    function open(event: Event) {
      const name = (event as CustomEvent<string>).detail;
      const find = {
        "native-controls": isNativeControls,
        simulator: isSimulator,
        deployments: isDeployments,
        youtube: isYoutube,
        weather: isWeather,
        pet: isPet,
        media: isCreative,
        polish: isCreative,
        create: isCreative,
      }[name];
      if (!find) return;
      const item = addons.find(find);
      const panel = item?.bundle.manifest.panels?.[0];
      if (item && panel) {
        setSelected({ addon: item.id, panel: panel.id });
        setMissing("");
        if (isYoutube(item)) openYoutube(true);
      } else {
        setMissing(name);
        window.location.hash = "artifacts";
      }
    }
    window.addEventListener("t2e:open-addon", open);
    return () => window.removeEventListener("t2e:open-addon", open);
  }, [addons]);
  if (!addons.some((a) => a.bundle.manifest.panels?.length) && !missing) return null;
  const addon = addons.find((item) => item.id === selected?.addon);
  const panel = addon?.bundle.manifest.panels?.find((p) => p.id === selected?.panel);
  const headers = addons.flatMap((item) =>
    (item.bundle.manifest.headers ?? []).map((header) => ({ item, header })),
  );
  const buttons = (menu: boolean) =>
    headers
      .filter(({ header }) => (header.placement === "menu") === menu)
      .map(({ item, header }) => (
        <Button
          key={`${item.id}:${header.id}`}
          onClick={() => {
            activate(item, header.panel);
            setMenuOpen(false);
          }}
        >
          {header.title}
        </Button>
      ));
  return (
    <aside aria-label="Installed add-ons">
      {missing && (
        <output>
          Install the{" "}
          {["media", "polish", "create"].includes(missing) ? "Creative Studio" : missing} add-on in
          the library to open this command.{" "}
          <Button variant="ghost" onClick={() => setMissing("")}>
            Dismiss
          </Button>
        </output>
      )}
      <header>
        {buttons(false)}
        {headers.some((h) => h.header.placement === "menu") && (
          <div>
            <Button aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
              Add-on menu
            </Button>
            {menuOpen && <div aria-label="Add-on menu entries">{buttons(true)}</div>}
          </div>
        )}
      </header>
      <nav aria-label="Add-on panels">
        {addons.flatMap(
          (item) =>
            item.bundle.manifest.panels?.map((p) => (
              <Button
                variant="ghost"
                aria-pressed={selected?.addon === item.id && selected?.panel === p.id}
                key={`${item.id}:${p.id}`}
                onClick={() => activate(item, p.id)}
              >
                {p.title}
              </Button>
            )) ?? [],
        )}
      </nav>
      {addon && panel && (
        <section>
          <h2>{panel.title}</h2>
          <Button variant="ghost" onClick={() => setSelected(null)}>
            Close panel
          </Button>
          <AddonActions item={addon} />
          {isNativeControls(addon) && <NativeControls />}
          {isDeployments(addon) && <DeploymentsPanel />}
          {isSimulator(addon) && <SimulatorPanel />}
          {isBilling(addon) && <BillingPanel />}
          {isPet(addon) && <PetControls />}
          {isWeather(addon) && <WeatherPanel />}
          {isCreative(addon) && <CreativeStudio />}
          {isTextEditor(addon) && <PolishPanel />}
          {!isNativeControls(addon) &&
            !isDeployments(addon) &&
            !isBilling(addon) &&
            !isPet(addon) &&
            !isWeather(addon) &&
            !isCreative(addon) &&
            !isTextEditor(addon) &&
            !isYoutube(addon) && (
              <AddonFrame title={panel.title} document={addon.bundle.files[panel.entry]} />
            )}
        </section>
      )}
      {openedYoutube && installed && <YoutubeAddon visible={!!addon && isYoutube(addon)} />}
    </aside>
  );
}
