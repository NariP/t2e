import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { dateKey, periodRange } from "../journal/period";
import { type Bot, query } from "../workspace/api";
import type { UiNode } from "./catalog";

export type Scope = { organization: string | null; project?: string };
type RefNode = Extract<UiNode, { type: "Bot" | "BotTasks" | "TodoBoard" | "Routine" }>;
type Row = { id: string | number; name: string; detail?: string };
async function resolve(node: RefNode, scope: Scope): Promise<Row[]> {
  const org = scope.organization;
  if (!org) throw Error("Choose an organization to open this record.");
  if (node.type === "Routine") {
    const all = await invoke<
      { id: string; spec: { name: string; project: string }; enabled: boolean }[]
    >("routines_control", { organization: org, action: { kind: "list" } });
    return all
      .filter((x) => x.id === node.props.id && (!scope.project || x.spec.project === scope.project))
      .map((x) => ({ id: x.id, name: x.spec.name, detail: x.enabled ? "Enabled" : "Paused" }));
  }
  if (node.type === "TodoBoard") {
    const range = periodRange(node.props.date ?? dateKey(), node.props.period);
    const rows = await query<
      { id: number; title: string; day: string; kind: string; org: string }[]
    >({
      kind: "entries",
      org,
      project: scope.project ?? null,
      tag: node.props.tag ?? "",
      ...range,
    });
    return rows
      .filter((r) => r.kind === "todo" && r.org === org)
      .map((r) => ({ id: r.id, name: r.title, detail: r.day }));
  }
  const bot = (await query<Bot[]>({ kind: "bots" })).find(
    (b) => b.id === node.props.id && b.org === org,
  );
  if (!bot) return [];
  if (node.type === "Bot") return [{ id: bot.id, name: bot.name, detail: bot.memory }];
  return query<Row[]>({ kind: "botTasks", id: bot.id, org, project: scope.project ?? null });
}
export function SavedReference({ node, scope }: { node: RefNode; scope: Scope }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setRows(null);
    setError("");
    void resolve(node, scope).then(
      (result) => {
        if (live) setRows(result);
      },
      (e) => {
        if (live) setError(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [node, scope]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <output>Loading saved records…</output>;
  if (!rows.length) return <p>No matching saved records.</p>;
  return (
    <ul>
      {rows.map((r) => (
        <li key={r.id}>
          <strong>{r.name}</strong> {r.detail}
        </li>
      ))}
    </ul>
  );
}
