import { type Text, useText } from "@/features/organizations/language";
import { useBotView, useWorkspacePart } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { type BranchNode, type StepState, branchTree, progress, stepState } from "@/lib/plan-view";
import { useSessionGit } from "@/lib/session-git";
import { BotAvatar, normalizeAvatar } from "../bot-avatar";
import { SessionGitLine } from "../session-git-line";
import { Item } from "../ui/rows";
import { ChatNext } from "./next";
import "./plan.css";
const mark: Record<StepState, string> = {
  done: "✅",
  running: "🔵",
  waiting: "🟡",
  failed: "🔴",
  ready: "⚪",
  blocked: "⏸",
};
const stepText = (t: Text): Record<StepState, string> => ({
  done: t("Done", "끝남"),
  running: t("Working", "작업 중"),
  waiting: t("Needs attention", "확인 필요"),
  failed: t("Failed", "실패"),
  ready: t("Not started · Ready to assign", "시작 전 · 맡길 수 있음"),
  blocked: t("Waiting for earlier tasks", "앞 task 기다림"),
});
export function ChatPlan({
  botId,
  planId,
  sessionId,
  messageId,
  canExecute,
}: { botId: string; planId: string; sessionId: string; messageId: string; canExecute: boolean }) {
  const t = useText();
  const data = useBotView(botId);
  const bot = data.bot;
  const plan = bot?.plans?.find((p) => p.id === planId);
  const linked = plan?.steps.map((s) => s.sessionId).filter((x): x is string => !!x) ?? [];
  const sessions = data.sessions;
  const projects = useWorkspacePart((d) => d.projects);
  const key = linked
    .map((id) => {
      const s = sessions.find((x) => x.id === id);
      return `${s?.status}${s?.updatedAt}`;
    })
    .join("|");
  const git = useSessionGit(linked, key);
  const states = plan
    ? plan.steps.map((st) =>
        stepState(
          st,
          plan.steps,
          (id) => sessions.find((s) => s.id === id)?.status,
          (id) => git[id],
        ),
      )
    : [];
  if (!bot || !plan)
    return (
      <div className="chat-block">
        <output>
          {data.loaded
            ? t("Couldn't find this plan.", "이 계획을 찾지 못했어요.")
            : t("Loading the plan…", "계획을 불러오는 중…")}
        </output>
      </div>
    );
  const p = progress(states);
  const ready = states.filter((s) => s === "ready").length;
  const home = (id: string) => {
    const project = sessions.find((s) => s.id === id)?.projectId;
    return projects?.find((p) => p.id === project)?.path;
  };
  const tree = branchTree(
    linked.flatMap((id) => {
      const g = git[id];
      return g ? [{ ...g, repo: home(id) || g.repo }] : [];
    }),
    t,
  );
  const openPrs = linked
    .map((id) => git[id])
    .flatMap((g) => (g?.pr && g.pr.state === "OPEN" && !g.pr.draft ? [{ ...g, pr: g.pr }] : []))
    .slice(0, 2);
  const options = [
    ...openPrs.map((g) => ({
      type: "reply" as const,
      label: t("Merge PR #{number}", "PR #{number} 머지", { number: g.pr.number }),
      prompt: t(
        "In {repo}, merge PR #{number} ({branch} → {base}) after checking that the checks passed.",
        "{repo}의 PR #{number}({branch} → {base})을 머지해 줘. 머지 전에 검사가 통과했는지 확인해.",
        { repo: g.repo, number: g.pr.number, branch: g.branch, base: g.pr.base },
      ),
    })),
    ...(ready > 0
      ? [
          {
            type: "reply" as const,
            label:
              ready === 1
                ? t("Assign the next task", "다음 task 1개 맡기기")
                : t("Assign the next {count} tasks", "다음 task {count}개 맡기기", {
                    count: ready,
                  }),
            prompt: t(
              "Assign all tasks in the plan “{title}” whose dependencies are complete now.",
              '계획 "{title}"에서 앞 task가 끝나 시작할 수 있는 task를 지금 한 번에 맡겨 줘.',
              { title: plan.title },
            ),
          },
        ]
      : []),
  ].slice(0, 3);
  return (
    <section
      className="chat-block plan-block"
      aria-label={t("{title} progress", "{title} 진척", { title: plan.title })}
    >
      <header className="plan-head">
        <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="idle" size={24} />
        <strong>{plan.title}</strong>
        <span className="plan-count">
          {t("{done}/{total} done", "{done}/{total} 끝남", { done: p.done, total: p.total })}
        </span>
      </header>
      <progress
        className="plan-bar"
        aria-label={t("Progress", "진행률")}
        value={p.percent}
        max={100}
      />
      <ol className="plan-steps">
        {plan.steps.map((st, i) => {
          const sid = st.sessionId;
          const g = sid ? git[sid] : null;
          const state = states[i];
          if (!state) return null;
          return (
            <li key={st.id} className={`plan-step is-${state}`}>
              <Item
                size="sm"
                type="button"
                disabled={!sid}
                onClick={() => sid && openCaptureSource({ sessionId: sid, messageId: "" })}
              >
                <span className="plan-step-head">
                  <span aria-hidden="true">{mark[state]}</span>
                  <strong>{st.title}</strong>
                  <small>
                    {stepText(t)[state]}
                    {state === "blocked" && st.after.length
                      ? ` (${st.after.map((a) => plan.steps.find((x) => x.id === a)?.title || a).join(", ")})`
                      : ""}
                  </small>
                </span>
                {g && <SessionGitLine git={g} link={false} />}
              </Item>
            </li>
          );
        })}
      </ol>
      {tree.length > 0 && (
        <div className="plan-tree" aria-label={t("Branch stack", "브랜치 계단")}>
          <p className="plan-tree-title">{t("Branches", "브랜치")}</p>
          {tree.map((r) => (
            <Branch key={`${r.repo}#${r.branch}`} node={r} />
          ))}
        </div>
      )}
      {options.length > 0 && (
        <ChatNext
          exclusive
          options={options}
          sessionId={sessionId}
          messageId={messageId ? `${messageId}:plan:${planId}` : ""}
          canExecute={canExecute}
        />
      )}
    </section>
  );
}
function pullRequestLabel(t: Text, pr: BranchNode["pr"]) {
  if (!pr) return "";
  if (pr.state === "MERGED")
    return ` · ${t("PR #{number} merged", "PR #{number} 머지됨", { number: pr.number })}`;
  if (pr.state === "CLOSED")
    return ` · ${t("PR #{number} closed", "PR #{number} 닫힘", { number: pr.number })}`;
  return ` · ${t("PR #{number} open", "PR #{number} 열림", { number: pr.number })}`;
}
function Branch({ node }: { node: BranchNode }) {
  const t = useText();
  return (
    <div className="plan-branch" style={{ paddingLeft: node.depth ? 14 : 0 }}>
      <span className="plan-branch-name">
        {node.depth ? "└ " : ""}
        {node.depth === 0 ? `${node.repo.split("/").pop()} · ` : ""}
        {node.branch}
        <small>
          {pullRequestLabel(t, node.pr)}
          {node.changed
            ? ` · ${t("{count} changed", "변경 {count}", { count: node.changed })}`
            : ""}
        </small>
      </span>
      {node.warnings.map((w) => (
        <span key={w} className="plan-branch-warn">
          ⚠ {w}
        </span>
      ))}
      {node.children.map((c) => (
        <Branch key={c.branch} node={c} />
      ))}
    </div>
  );
}
