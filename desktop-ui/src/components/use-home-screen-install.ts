import { attempt } from "@/lib/attempt";
import { useWindowEvent } from "@/lib/use-event";
import { useState } from "react";

type InstallEvent = Event & { prompt: () => Promise<unknown> };

export function useHomeScreenInstall() {
  const [installed, setInstalled] = useState(
    () =>
      matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
  );
  const [request, setRequest] = useState<InstallEvent | null>(null);
  useWindowEvent("beforeinstallprompt", (event: Event) => {
    event.preventDefault();
    setRequest(event as InstallEvent);
  });
  useWindowEvent("appinstalled", () => {
    setInstalled(true);
    setRequest(null);
  });
  async function install() {
    if (!request) return;
    setRequest(null);
    await attempt(
      async () => {
        await request.prompt();
      },
      (error) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
      },
    );
  }
  return { available: !installed && request !== null, install };
}
