import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { attemptSync } from "../../lib/attempt";
import { CalendarProposal } from "../artifacts/CalendarProposal";
import { AddonFrame } from "../artifacts/Preview";
import type { Document } from "../artifacts/author";
import { library } from "../artifacts/client";
import { ChromeImport } from "../browser/ChromeImport";
import { BrowserRequestCard } from "../browser/RequestCard";
import { References } from "../organizations/References";
import type { Language } from "../organizations/language";
import { AgentView } from "./AgentView";
import { Chart } from "./Chart";
import { ResponseCard } from "./ResponseCard";
import { chartSchema, splitBlocks } from "./catalog";
import "./views.css";
const addonRef = z.strictObject({ id: z.uuid(), panel: z.string().min(1).max(120) });
function InstalledBlock({ source }: { source: string }) {
  const [view, setView] = useState<{ title: string; doc: Document }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    async function load() {
      const ref = addonRef.parse(JSON.parse(source));
      const item = (await library.list(null)).find(
        (i) => i.id === ref.id && i.origin && i.bundle.manifest.kind === "addon",
      );
      const panel = item?.bundle.manifest.panels?.find((p) => p.id === ref.panel);
      if (!item || !panel) throw Error("This add-on block is unavailable.");
      return { title: panel.title, doc: item.bundle.files[panel.entry] };
    }
    void load().then(
      (v) => {
        if (live) setView(v);
      },
      () => {
        if (live) setError("This add-on block is unavailable.");
      },
    );
    return () => {
      live = false;
    };
  }, [source]);
  if (!view) return <output>{error || "Opening add-on…"}</output>;
  return <AddonFrame title={view.title} document={view.doc} />;
}
export function MessageBody({
  text,
  organization,
  project,
  onDraft,
  bot,
  message,
  options,
  thread,
  language,
}: {
  bot?: string;
  message?: number;
  options?: { runner: string; model: string; effort: string | null };
  thread?: string;
  language?: Language;
  text: string;
  organization: string | null;
  project?: string;
  onDraft?: (s: string) => void;
}) {
  const parts = useMemo(() => splitBlocks(text), [text]);
  const scope = useMemo(() => ({ organization, project }), [organization, project]);
  return (
    <>
      {parts.map((part) => {
        if (part.kind === "text")
          return (
            <References
              key={part.offset}
              text={part.value}
              thread={project ? thread : undefined}
              organization={organization}
              language={language}
            />
          );
        if (part.kind === "browser-request")
          return (
            <BrowserRequestCard
              key={part.offset}
              source={part.value}
              thread={thread}
              onDraft={onDraft}
              organization={organization}
              ko={language === "ko"}
            />
          );
        if (part.kind === "chrome-import")
          return organization ? (
            <ChromeImport key={part.offset} org={organization} ko={language === "ko"} />
          ) : (
            <p key={part.offset}>
              {language === "ko"
                ? "크롬 로그인을 가져올 조직을 선택하세요."
                : "Choose an organization to import Chrome logins."}
            </p>
          );
        if (part.kind === "calendar")
          return <CalendarProposal key={part.offset} source={part.value} onDraft={onDraft} />;
        if (part.kind === "addon") return <InstalledBlock key={part.offset} source={part.value} />;
        if (part.kind === "ui")
          return (
            <AgentView key={part.offset} source={part.value} scope={scope} onDraft={onDraft} />
          );
        if (part.kind !== "chart")
          return (
            <ResponseCard
              key={part.offset}
              kind={part.kind}
              source={part.value}
              scope={scope}
              message={message}
              options={options}
              bot={bot}
              thread={thread}
              onDraft={onDraft}
            />
          );
        return attemptSync(
          () => {
            if (part.value.length > 20000) throw Error();
            return <Chart key={part.offset} value={chartSchema.parse(JSON.parse(part.value))} />;
          },
          () => {
            return <output key={part.offset}>This response contains an invalid chart.</output>;
          },
        );
      })}
    </>
  );
}
