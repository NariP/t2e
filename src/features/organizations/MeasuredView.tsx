import { type ReactNode, useLayoutEffect } from "react";
import { timings } from "./timings";
export function MeasuredView({
  view,
  enabled,
  children,
}: { view: string; enabled: boolean; children: ReactNode }) {
  const sample = timings.start(view, enabled);
  useLayoutEffect(() => {
    if (sample) timings.commit(sample.view, sample.at, performance.now());
  }, [sample]);
  return children;
}
