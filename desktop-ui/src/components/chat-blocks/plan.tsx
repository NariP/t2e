import { useText } from "@/features/organizations/language";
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
const text: Record<StepState, string> = {
  done: "끝남",
  running: "작업 중",
  waiting: "확인 필요",
  failed: "실패",
  ready: "시작 전 · 맡길 수 있음",
  blocked: "앞 task 기다림",
};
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
        <output>{data.loaded ? "이 계획을 찾지 못했어요." : "계획을 불러오는 중…"}</output>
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
      label: `PR #${g.pr.number} 머지`,
      prompt: `${g.repo}의 PR #${g.pr.number}(${g.branch} → ${g.pr.base})을 머지해 줘. 머지 전에 검사가 통과했는지 확인해.`,
    })),
    ...(ready > 0
      ? [
          {
            type: "reply" as const,
            label: `다음 task ${ready}개 맡기기`,
            prompt: `계획 "${plan.title}"에서 앞 task가 끝나 시작할 수 있는 task를 지금 한 번에 맡겨 줘.`,
          },
        ]
      : []),
  ].slice(0, 3);
  return (
    <section className="chat-block plan-block" aria-label={`${plan.title} 진척`}>
      <header className="plan-head">
        <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="idle" size={24} />
        <strong>{plan.title}</strong>
        <span className="plan-count">
          {p.done}/{p.total} 끝남
        </span>
      </header>
      <progress className="plan-bar" aria-label="진행률" value={p.percent} max={100} />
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
                    {text[state]}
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
        <div className="plan-tree" aria-label="브랜치 계단">
          <p className="plan-tree-title">브랜치</p>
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
const prStates: Record<string, string> = { MERGED: "머지됨", CLOSED: "닫힘" };
function pullRequestLabel(pr: BranchNode["pr"]) {
  if (!pr) return "";
  return ` · PR #${pr.number} ${prStates[pr.state] ?? "열림"}`;
}
function Branch({ node }: { node: BranchNode }) {
  return (
    <div className="plan-branch" style={{ paddingLeft: node.depth ? 14 : 0 }}>
      <span className="plan-branch-name">
        {node.depth ? "└ " : ""}
        {node.depth === 0 ? `${node.repo.split("/").pop()} · ` : ""}
        {node.branch}
        <small>
          {pullRequestLabel(node.pr)}
          {node.changed ? ` · 변경 ${node.changed}` : ""}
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
