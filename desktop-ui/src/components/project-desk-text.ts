import type { Text } from "@/features/organizations/language";

export function paneText(t: Text, title: string, index: number) {
  return {
    move: t("Move {title} panel", "{title} 패널 이동", { title }),
    close: t("Close {title} panel", "{title} 패널 닫기", { title }),
    resize: t("Resize panel {number}", "패널 {number} 너비 조절", { number: index + 1 }),
    moveHelp: t(
      "Drag the title to move it. With the keyboard, press Option and the left or right arrow.",
      "제목을 끌어서 위치를 바꿀 수 있어요. 키보드는 Option과 좌우 화살표를 누르세요.",
    ),
    chatId: t("Chat ID", "대화 ID"),
    empty: t(
      "Choose a project from the list on the left.",
      "왼쪽 목록에서 프로젝트를 선택해 주세요.",
    ),
  };
}
