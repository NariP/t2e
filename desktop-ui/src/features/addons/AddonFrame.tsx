import { useWindowEvent } from "@/lib/use-event";
import { useMemo, useRef } from "react";
import { AddonSimulator } from "./AddonSimulator";
import { type AddonView, type StaticView, addonDocument } from "./frame-document";

export type FrameRequest = { type: "run"; addon: string; script: string };
const parse = (data: unknown): FrameRequest | null => {
  const d = data as Partial<FrameRequest> | null;
  return d && d.type === "run" && typeof d.script === "string"
    ? { type: "run", addon: typeof d.addon === "string" ? d.addon : "", script: d.script }
    : null;
};

type FrameProps<View> = {
  title: string;
  view: View;
  onRequest?: (request: FrameRequest) => void;
};

export function AddonFrame({ title, view, onRequest }: FrameProps<AddonView>) {
  if (view.type === "simulator") return <AddonSimulator view={view} />;
  return <StaticFrame title={title} view={view} onRequest={onRequest} />;
}

function StaticFrame({ title, view, onRequest }: FrameProps<StaticView>) {
  const frame = useRef<HTMLIFrameElement>(null);
  const source = useMemo(
    () => addonDocument(view, title, crypto.randomUUID().replace(/-/g, "")),
    [view, title],
  );
  useWindowEvent("message", (event) => {
    if (!frame.current || event.source !== frame.current.contentWindow) return;
    const request = parse(event.data);
    if (request) onRequest?.(request);
  });
  return (
    <iframe
      ref={frame}
      className="addon-frame"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={source}
    />
  );
}
