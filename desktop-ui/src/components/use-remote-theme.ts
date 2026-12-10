import { useStored } from "@/lib/stored";
import { useLayoutEffect } from "react";

export type RemoteTheme = "system" | "light" | "dark";
const storageKey = "t2e.remote.theme";

export function useRemoteTheme() {
  const [stored, select] = useStored(storageKey);
  const preference: RemoteTheme = stored === "light" || stored === "dark" ? stored : "system";
  useLayoutEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      const dark = preference === "system" ? system.matches : preference === "dark";
      const root = document.documentElement;
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
      const color = getComputedStyle(root).getPropertyValue("--background").trim();
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
    }
    apply();
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [preference]);

  return { preference, select: select as (value: RemoteTheme) => void };
}
