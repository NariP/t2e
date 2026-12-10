import { mark } from "@/lib/jank-probe";
import { Profiler, type ReactNode } from "react";
export function Timed({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Profiler
      id={id}
      onRender={(name, phase, actual) => {
        if (actual >= 4) mark(`render:${name}${phase === "mount" ? ":mount" : ""}`, actual);
      }}
    >
      {children}
    </Profiler>
  );
}
