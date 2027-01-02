import type { Text } from "@/features/organizations/language";
import { sessionStatusLabel } from "@/lib/session-status";
import type { Engines, Session } from "@/lib/workspace";

type SettingsEntry = Session["settingsHistory"][number];
export function describeSetting(entry: SettingsEntry, t: Text) {
  switch (entry.event) {
    case "external_session":
      return t("Connected an existing session", "기존 세션 연결");
    case "compaction":
      return t("Chat compacted", "대화 압축 완료");
    case "context":
      return t("Passed {count} characters of project memory", "프로젝트 기억 {count}자 전달", {
        count: entry.injectedChars || 0,
      });
    default:
      if (entry.effort === "default")
        return t("{model} · Runner's default effort", "{model} · 에포트 실행기 기본값", {
          model: entry.model,
        });
      return t("{model} · Effort {effort}", "{model} · 에포트 {effort}", {
        model: entry.model,
        effort: entry.effort,
      });
  }
}

export function engineStatus(
  engine: Engines["claude"] | Engines["codex"] | undefined,
  loginHint: string,
  t: Text,
) {
  if (!engine) return t("Checking", "확인 중");
  if (engine.subscription) return t("Subscription connected", "구독 연결");
  return engine.installed ? loginHint : t("Install CLI", "설치 필요");
}
export function completedStatus(session: Session, t: Text) {
  const status = sessionStatusLabel(session, t);
  return session.status === "completed"
    ? t("{status} · Saved to the project task records", "{status} · 프로젝트 작업 기록에 저장됨", {
        status,
      })
    : status;
}
