import { invoke } from "@tauri-apps/api/core";
import { Fragment, useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { openBrowserLink } from "../browser/Panel";
import type { Language } from "./language";
import { useDirectory } from "./store";

type Ref =
  | { kind: "web"; value: string }
  | { kind: "file"; value: string; path: string; line: number };
function split(text: string) {
  const parts: { offset: number; value: string; ref?: Ref }[] = [];
  const re =
    /(?<![\p{L}\p{N}._~:/\\-])(?:https?:\/\/[^\s<>"'`]+|(?:[\p{L}\p{N}_@.-]+\/)*[\p{L}\p{N}_@-]+\.[\p{L}\p{N}_-]+:[1-9]\d{0,6})(?![\p{L}\p{N}_])/gu;
  let end = 0;
  for (const m of text.matchAll(re)) {
    let raw = m[0];
    let ref: Ref | undefined;
    if (/^https?:/u.test(raw)) {
      raw = raw.replace(/[.,;!?\]}]+$/u, "");
      while (raw.endsWith(")") && raw.split(")").length > raw.split("(").length)
        raw = raw.slice(0, -1);
      try {
        const url = new URL(raw);
        if (!url.username && !url.password) ref = { kind: "web", value: raw };
      } catch {}
    } else {
      const [path, line] = raw.split(":");
      if (path.split("/").every((s) => s !== ".." && s !== "." && s !== ".git"))
        ref = { kind: "file", value: raw, path, line: Number(line) };
    }
    if (ref) {
      if (m.index > end) parts.push({ offset: end, value: text.slice(end, m.index) });
      parts.push({ offset: m.index, value: raw, ref });
      end = m.index + raw.length;
    }
  }
  if (end < text.length) parts.push({ offset: end, value: text.slice(end) });
  return parts;
}

function WebLink({
  url,
  organization,
  ko,
}: { url: string; organization: string | null; ko: boolean }) {
  const { directory } = useDirectory();
  const [chosen, choose] = useState(organization ?? "");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const org = directory?.organizations.some((o) => o.id === chosen) ? chosen : "";
  async function open(where: "app" | "chrome") {
    if (!org) return;
    try {
      setError("");
      if (where === "app") openBrowserLink(org, url);
      else await invoke("chrome_open_url", { organizationId: org, profileId: null, url });
      setDone(true);
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <div>
      {!organization && (
        <Label>
          {ko ? "브라우저 조직" : "Browser organization"}
          <Select value={org} onChange={(e) => choose(e.target.value)}>
            <option value="">{ko ? "조직 선택" : "Choose organization"}</option>
            {directory?.organizations.map((o) => (
              <option value={o.id} key={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Label>
      )}
      <Button disabled={!org} onClick={() => void open("app")}>
        {ko ? "내장 브라우저에서 열기" : "Open in built-in browser"}
      </Button>
      <Button disabled={!org} onClick={() => void open("chrome")}>
        {ko ? "Chrome에서 열기" : "Open in Chrome"}
      </Button>
      {done && <output>{ko ? "링크를 열었어요." : "Opened link."}</output>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function References({
  text,
  thread,
  organization,
  language = "en",
}: { text: string; thread?: string; organization: string | null; language?: Language }) {
  const parts = useMemo(() => split(text), [text]);
  const [selected, setSelected] = useState<Ref | null>(null);
  const [file, setFile] = useState<{ path: string; lines: string[]; line: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ko = language === "ko";
  async function select(ref: Ref) {
    setSelected(ref);
    setFile(null);
    setError("");
    if (ref.kind !== "file" || !thread) return;
    setBusy(true);
    await attempt(
      async () => {
        const body = await invoke<string>("project_git", {
          thread,
          action: "reference",
          path: ref.path,
        });
        const lines = body.split(/\r?\n/);
        if (ref.line > lines.length)
          throw Error(ko ? "이 줄은 파일에 없어요." : "This line is outside the file.");
        setFile({ path: ref.path, lines, line: ref.line });
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <>
      <p>
        {parts.map((part) =>
          part.ref && (part.ref.kind === "web" || thread) ? (
            <Button
              key={part.offset}
              variant="ghost"
              disabled={busy}
              onClick={() => part.ref && void select(part.ref)}
            >
              {part.value}
            </Button>
          ) : (
            <Fragment key={part.offset}>{part.value}</Fragment>
          ),
        )}
      </p>
      {selected?.kind === "web" && (
        <WebLink key={selected.value} url={selected.value} organization={organization} ko={ko} />
      )}
      {file && (
        <section aria-label={file.path}>
          <h4>
            {file.path} · {file.line}
          </h4>
          <pre>
            {file.lines.slice(Math.max(0, file.line - 6), file.line + 5).map((line, i) => {
              const n = Math.max(1, file.line - 5) + i;
              return (
                <Fragment key={n}>
                  {n} {n === file.line ? <mark>{line}</mark> : line}
                  {"\n"}
                </Fragment>
              );
            })}
          </pre>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
