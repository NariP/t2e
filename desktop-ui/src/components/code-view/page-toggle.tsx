import { type PageMode, readPageMode, savePageMode } from "@/lib/code-view";
import { type PageKind, pageKind } from "@/lib/page-view";
import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";

const LABEL: Record<PageKind, string> = { html: "HTML 보기", markdown: "문서 보기" };

export function usePageView(path: string, line?: number) {
  const kind = pageKind(path);
  const [modes, setModes] = useState(() => ({
    html: readPageMode("html"),
    markdown: readPageMode("markdown"),
  }));
  const mode: PageMode = kind && !line ? modes[kind] : "code";
  function choose(next: PageMode) {
    if (!kind) return;
    setModes((old) => ({ ...old, [kind]: next }));
    savePageMode(kind, next);
  }
  return { kind, mode, drawn: mode === "page" ? kind : null, choose };
}

export function PageToggle({
  kind,
  mode,
  onChange,
}: { kind: PageKind; mode: PageMode; onChange: (mode: PageMode) => void }) {
  return (
    <Tabs value={mode} onValueChange={(v) => onChange(v as PageMode)}>
      <TabsList aria-label={LABEL[kind]}>
        <TabsTrigger value="code">코드</TabsTrigger>
        <TabsTrigger value="page">화면</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
