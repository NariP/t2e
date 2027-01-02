import assert from "node:assert/strict";
import test from "node:test";
import { isOpenablePanel } from "../src/lib/open-panel.ts";
import {
  builtinPanelIds,
  isBuiltinPanel,
  panelCatalog,
  panelTitle,
} from "../src/lib/panel-catalog.ts";
import { slashCommands } from "../src/lib/slash-commands.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("the agent may open exactly the registered panels marked agent-openable", () => {
  for (const id of builtinPanelIds)
    assert.equal(isOpenablePanel(id), panelCatalog[id].agent, `${id} agent access`);
  assert.deepEqual(
    builtinPanelIds.filter((id) => !panelCatalog[id].agent),
    ["rename", "resume", "compact"],
  );
});

test("every slash command that opens a panel names a registered panel", () => {
  for (const command of slashCommands)
    if ("panel" in command)
      assert.ok(isBuiltinPanel(command.panel), `/${command.name} → ${command.panel}`);
});

test("account-tag panels are registered once with how their account chooser is shown", () => {
  assert.deepEqual(
    Object.fromEntries(
      builtinPanelIds.flatMap((id) => {
        const tag = (panelCatalog[id] as { accountTag?: string }).accountTag;
        return tag ? [[id, tag]] : [];
      }),
    ),
    {
      chrome: "toolbar",
      gmail: "toolbar",
      "google-calendar": "toolbar",
      "vault-import": "toolbar",
      "vault-transfer": "toolbar",
      browser: "own",
    },
  );
  for (const id of builtinPanelIds) assert.ok(panelTitle(textFor("ko"), id), `${id} has a title`);
});

test("panel titles", () => {
  const run = (t: Text) => {
    assert.equal(panelTitle(t, "gmail"), t("Connect Gmail", "Gmail 연결"));
    assert.equal(
      panelTitle(t, "google-calendar"),
      t("Connect Google Calendar", "Google 캘린더 연결"),
    );
    assert.equal(panelTitle(t, "figma-login"), t("Sign in to Figma", "Figma 로그인"));
    return builtinPanelIds.map((id) => panelTitle(t, id));
  };
  assert.deepEqual(run(textFor("ko")), [
    "시뮬레이터",
    "MCP 연결",
    "배포 대시보드",
    "터미널",
    "기존 Chrome 연결",
    "Gmail 연결",
    "Google 캘린더 연결",
    "키 등록",
    "키·비밀번호 가져오기",
    "금고 이전",
    "Figma 로그인",
    "이름 변경",
    "대화 이어하기",
    "사용량",
    "대화 압축",
    "원격 제어",
    "할 일",
    "일지",
    "생성 현황",
    "브라우저",
    "사용량",
    "도구·스킬",
    "상호 리뷰",
    "날씨",
    "변경 파일",
    "메모리",
    "워크플로우",
    "결과물",
    "설정",
    "봇 일",
    "task",
    "협업 보드",
    "인사이트",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Simulator",
    "MCP connections",
    "Deployment dashboard",
    "Terminal",
    "Existing Chrome connection",
    "Connect Gmail",
    "Connect Google Calendar",
    "Add a key",
    "Import keys and passwords",
    "Move the vault",
    "Sign in to Figma",
    "Rename",
    "Resume a chat",
    "Usage",
    "Compact the chat",
    "Remote control",
    "To-do",
    "Journal",
    "Creation status",
    "Browser",
    "Usage",
    "Tools & skills",
    "Cross-review",
    "Weather",
    "Changed files",
    "Memory",
    "Workflow",
    "Output",
    "Settings",
    "Bot work",
    "task",
    "Collaboration board",
    "Insights",
  ]);
});
