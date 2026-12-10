import { invoke } from "@tauri-apps/api/core";
import { visibleDirectory } from "../organizations/preferences";
import { loadPreferences } from "../organizations/preferences-store";
import { readDirectory } from "../organizations/store";
import type { Artifact } from "./author";
import type { ArtifactReply } from "./chat";
import { type SkillGuard, reviewScript } from "./script";

type Target = {
  organization: string;
  error?: string;
  source: string;
  workflow: Artifact;
  report: string;
  guard: SkillGuard;
};
export async function reportRequest(
  message: string,
  thread?: string,
): Promise<ArtifactReply | null> {
  if (!thread) return null;
  const text = message.trim();
  const write = text.match(
    /^(?:리포트\s*(?:써\s*줘|작성해\s*줘)|write (?:a |the )?report|run skill\s+([^|]+))[.!?]?$/iu,
  );
  const send = text.match(
    /^(?:(.+?)(?:에도|에)\s*(?:같이\s*)?(?:보내\s*줘|전송해\s*줘)|also send (?:it |the report )?to\s+(.+?))[.!?]?$/iu,
  );
  if (!write && !send) return null;
  const allowed = async () =>
    visibleDirectory(await readDirectory(), (await loadPreferences()).privacy);
  const directory = await allowed();
  const label = (send?.[1] ?? send?.[2])?.trim().toLocaleLowerCase();
  const target = label
    ? directory.organizations.find((o) =>
        [o.name, o.id].some((s) => s.toLocaleLowerCase() === label),
      )
    : null;
  if (send && !target) return { text: "That organization is unavailable." };
  let rows: Target[];
  try {
    rows = await invoke<Target[]>("skill_delivery", {
      request: {
        op: "prepare",
        thread,
        topic: write ? (write[1]?.trim() ?? "report") : null,
        additional: target?.id ?? null,
      },
    });
  } catch (e) {
    return { text: String(e) };
  }
  if (write) {
    if (rows.every((r) => r.error?.includes("no grant")) && !write[1]) return null;
    return { text: rows.map((r) => r.error ?? r.report).join("\n") };
  }
  const actions: {
    org: string;
    text: string;
    run?: Awaited<ReturnType<typeof reviewScript>>["execute"];
  }[] = [];
  for (const row of rows) {
    if (row.error) {
      actions.push({ org: row.organization, text: `Skipped ${row.organization} · ${row.error}` });
      continue;
    }
    try {
      const inputs = Object.fromEntries(
        (row.workflow.bundle.manifest.calls ?? [])
          .filter((s) => s.input)
          .map((s) => [s.input as string, { text: row.report }]),
      );
      const review = await reviewScript(
        row.workflow,
        { organization: row.organization, project: row.source },
        inputs,
        undefined,
        row.guard,
      );
      actions.push({
        org: row.organization,
        text: `${row.organization}\n${review.text}`,
        run: review.execute,
      });
    } catch (e) {
      actions.push({ org: row.organization, text: `Skipped ${row.organization} · ${String(e)}` });
    }
  }
  const preview = actions.map((a) => a.text).join("\n");
  return {
    text: preview,
    ...(actions.some((a) => a.run)
      ? {
          label: "Approve report deliveries",
          run: async () => {
            const result: string[] = [];
            for (const a of actions) {
              if (!a.run) {
                result.push(a.text);
                continue;
              }
              try {
                if (!(await allowed()).organizations.some((v) => v.id === a.org))
                  throw Error("Organization unavailable");
                const out = await a.run();
                if (out.error || out.completed !== out.total)
                  throw Error(out.error ?? "One or more steps failed.");
                result.push(`Sent to ${a.org}`);
              } catch (e) {
                result.push(`Skipped ${a.org} · ${String(e)}`);
              }
            }
            return result.join("\n");
          },
        }
      : {}),
  };
}
