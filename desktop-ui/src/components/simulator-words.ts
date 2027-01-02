import type { Text } from "@/features/organizations/language";
import type { Session } from "./simulator-policy";

export const simulatorWords = (t: Text) => ({
  failed: t("Couldn't finish the simulator action.", "시뮬레이터 작업을 마치지 못했어요."),
  noScreen: t("Couldn't load the simulator screen.", "시뮬레이터 화면을 불러오지 못했어요."),
  macOnly: t(
    "The simulator is available in T2E on a Mac.",
    "시뮬레이터는 Mac 티투이에서 사용할 수 있어요.",
  ),
  unavailable: (platform: string) =>
    t(
      "{platform}: the development environment needs setting up.",
      "{platform}: 개발 환경 준비가 필요해요.",
      {
        platform,
      },
    ),
  agentHint: t(
    "Ask in the chat for what to do on this device. You can take control again at any time.",
    "대화에서 이 기기로 할 작업을 요청하세요. 직접 조작으로 언제든 돌아올 수 있어요.",
  ),
  preparing: t("Preparing the device…", "기기를 준비하고 있어요…"),
  owners: {
    agent: t("T2E is in control", "티투이가 조작 중"),
    human: t("You are in control", "내가 조작 중"),
  } satisfies Record<NonNullable<Session["owner"]>, string>,
});
