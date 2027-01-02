import type { Text } from "@/features/organizations/language";

export const browserWords = (t: Text) => ({
  failed: t("Couldn't finish the browser action.", "브라우저 동작을 마치지 못했어요."),
  loadFailed: t("Couldn't load browser tabs.", "브라우저 탭을 불러오지 못했어요."),
  defaultLogin: (tag: string) => t("{tag} · Default sign-in", "{tag} · 기본 로그인", { tag }),
  browser: (tag: string) => t("{tag} browser", "{tag} 브라우저", { tag }),
  perSpace: t("Browser per space", "공간별 브라우저"),
  chooseOrg: t("Choose an organization in the sidebar.", "사이드바에서 조직을 선택해 주세요."),
  keptApart: t(
    "Each space keeps its own tabs and sign-ins.",
    "각 공간의 탭과 로그인 상태가 따로 유지돼요.",
  ),
  shared: t(
    "Web tools in the same sign-in space share their sign-ins.",
    "같은 로그인 공간의 웹 도구는 로그인 상태를 함께 사용해요.",
  ),
  macOnly: t(
    "Websites open inside the installed T2E Mac app.",
    "웹사이트는 설치한 T2E Mac 앱 안에서 열 수 있어요.",
  ),
  chrome: t("Connect a Chrome profile", "Chrome 프로필 연결"),
  chromeHelp: t(
    "Connect the extension from the Chrome profile you want to use. You can also sign in to sites directly in the built-in browser.",
    "사용할 Chrome 프로필에서 확장을 연결해 주세요. 내장 브라우저에서도 사이트에 직접 로그인할 수 있어요.",
  ),
});
