import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { type Language, type RunnerId, runnerChoices } from "../onboarding/model";
export const todayCall = <T,>(organization: string, action: Record<string, unknown>) =>
  invoke<T>("today_control", { organization, action });
export type Draft = { id: number; text: string; runner: RunnerId; done: boolean; created: number };
export function SavedRequests({ org, language }: { org: string; language: Language }) {
  const ko = language === "ko";
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Draft[]>([]);
  const [text, setText] = useState("");
  const [runner, setRunner] = useState<RunnerId>("codex");
  const [filter, setFilter] = useState("all");
  const [editing, edit] = useState<number | null>(null);
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  async function act(action: Record<string, unknown>) {
    if (busy) return;
    work(true);
    report("");
    await attempt(
      async () => {
        setRows(await todayCall(org, action));
        setOpen(true);
        if (action.kind === "saveDraft") {
          edit(null);
          setText("");
        }
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  return (
    <section>
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : void act({ kind: "drafts" }))}
      >
        {ko ? "저장된 요청" : "Saved requests"}
      </Button>
      {open && (
        <>
          <Label>
            {ko ? "표시할 요청" : "Show requests"}
            <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">{ko ? "전체" : "All"}</option>
              <option value="draft">{ko ? "초안" : "Drafts"}</option>
              <option value="done">{ko ? "완료" : "Completed"}</option>
            </Select>
          </Label>
          <ul>
            {rows
              .filter((r) => filter === "all" || r.done === (filter === "done"))
              .map((r) => (
                <li key={r.id}>
                  <strong>{r.text}</strong> · {r.runner} ·{" "}
                  {new Date(r.created * 1000).toLocaleDateString(ko ? "ko-KR" : "en-US")}{" "}
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      edit(r.id);
                      setText(r.text);
                      setRunner(r.runner);
                    }}
                  >
                    {ko ? "수정" : "Edit request"}
                  </Button>{" "}
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act({ ...r, created: undefined, kind: "saveDraft", done: !r.done })
                    }
                  >
                    {r.done
                      ? ko
                        ? "초안으로 되돌리기"
                        : "Reopen request"
                      : ko
                        ? "완료 표시"
                        : "Mark complete"}
                  </Button>
                </li>
              ))}
          </ul>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act({
                kind: "saveDraft",
                id: editing,
                text,
                runner,
                done: rows.find((r) => r.id === editing)?.done ?? false,
              });
            }}
          >
            <Label>
              {ko ? "요청 초안" : "Request draft"}
              <Textarea
                required
                maxLength={16000}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Label>
            <Label>
              {ko ? "요청 실행기" : "Request runner"}
              <Select value={runner} onChange={(e) => setRunner(e.target.value as RunnerId)}>
                {runnerChoices.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Label>
            <Button type="submit" disabled={busy}>
              {ko ? "요청 저장" : "Save request"}
            </Button>
          </form>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function DailyReport({
  org,
  bot,
  language,
}: { org: string; bot: string; language: Language }) {
  const ko = language === "ko";
  const [state, setState] = useState<{ time: string; enabled: boolean } | null>(null);
  const [time, setTime] = useState("18:00");
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  async function action(kind: "report" | "setReport", enabled = false) {
    work(true);
    report("");
    await attempt(
      async () => {
        const row = await todayCall<{ time: string; enabled: boolean }>(
          org,
          kind === "report" ? { kind, bot } : { kind, bot, time, enabled, language },
        );
        setState(row);
        setTime(row.time);
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  return (
    <section>
      <Button
        variant="ghost"
        aria-expanded={!!state}
        disabled={busy}
        onClick={() => (state ? setState(null) : void action("report"))}
      >
        {ko ? "일일 보고" : "Daily report"}
      </Button>
      {state && (
        <>
          <Label>
            {ko ? "보고 시각" : "Report time"}
            <Input required type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Label>
          {state.enabled && (
            <Button
              variant="outline"
              disabled={busy || !time}
              onClick={() => void action("setReport", true)}
            >
              {ko ? "시각 저장" : "Save report time"}
            </Button>
          )}
          <Button disabled={busy || !time} onClick={() => void action("setReport", !state.enabled)}>
            {state.enabled
              ? ko
                ? "일일 보고 끄기"
                : "Disable daily report"
              : ko
                ? "일일 보고 켜기"
                : "Enable daily report"}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
