import assert from "node:assert/strict";
import test from "node:test";
import {
  classifiedPrompt,
  connectorDraftId,
  connectorSource,
} from "../src/lib/connector-actions.ts";
import { errorText } from "../src/lib/error-text.ts";

test("a connector draft block is a card only when it is exactly an id", () => {
  assert.equal(connectorDraftId('{"id":"d-1"}'), "d-1");
  for (const source of ['{"id":"d-1","name":"x"}', '{"id":""}', "{}", "d-1", '{"id":'])
    assert.equal(connectorDraftId(source), null);
});

test("an approval's classification comes from its options and its details stay as written", () => {
  assert.deepEqual(
    classifiedPrompt('Orders · Add order\nInput: {"name":"pen"}\nAccount: key-1', {
      operation: "create",
    }),
    {
      title: "Orders · Add order",
      details: 'Input: {"name":"pen"}\nAccount: key-1',
      operation: "create",
    },
  );
});

test("an approval stored with the legacy classification line keeps its classification and other approvals stay as they are", () => {
  const prompt = 'Orders · Add order\n분류: create\n입력: {"name":"pen"}\n계정: key-1';
  assert.deepEqual(classifiedPrompt(prompt, { operation: "create" }), {
    title: "Orders · Add order",
    details: '입력: {"name":"pen"}\n계정: key-1',
    operation: "create",
  });
  assert.equal(classifiedPrompt(prompt).operation, "create");
  assert.equal(classifiedPrompt("Orders · Remove\n분류: delete", null).operation, "delete");
  for (const plain of ["Proceed with the review?", "Deploy\n분류: publish", "분류: create"])
    assert.deepEqual(classifiedPrompt(plain, {}), { title: plain, details: "" });
  assert.deepEqual(classifiedPrompt("Deploy", { operation: "toString" }), {
    title: "Deploy",
    details: "",
  });
});

test("a connector's source reads as made here, Git with its address or a folder with its path", () => {
  assert.equal(connectorSource(null), "직접 만듦");
  assert.equal(
    connectorSource("git:https://git.example.invalid/tools.git"),
    "Git · https://git.example.invalid/tools.git",
  );
  assert.equal(connectorSource("local:/synthetic/tools"), "폴더 · /synthetic/tools");
});

test("a missing or closed connector draft is explained in the reader's language", () => {
  assert.equal(
    errorText("Connector draft not found.", "커넥터 미리보기를 불러오지 못했어요.", "ko").text,
    "커넥터 미리보기를 불러오지 못했어요. 커넥터 초안을 찾을 수 없어요. 커넥터를 다시 요청해 주세요.",
  );
  assert.match(
    errorText("This draft was discarded.", "커넥터를 등록하지 못했어요.", "ko").text,
    /닫은 초안이에요/,
  );
});

test("connector summaries, actions and sources follow the display language", async () => {
  const { setDisplayLanguage } = await import("../src/lib/error-text.ts");
  const { draftDetails, OPERATIONS } = await import("../src/lib/connector-actions.ts");
  try {
    for (const language of ["ko", "en"] as const) {
      setDisplayLanguage(language);
      const ko = language === "ko";
      assert.deepEqual(
        Object.values(OPERATIONS).map((item) => item.label),
        ko ? ["생성", "조회", "수정", "삭제"] : ["Create", "Read", "Edit", "Delete"],
      );
      assert.equal(connectorSource(null), ko ? "직접 만듦" : "Made here");
      assert.equal(connectorSource("local:abc"), ko ? "폴더 · abc" : "Folder · abc");
      assert.deepEqual(
        draftDetails({
          origin: "https://a.test",
          changes: undefined,
          requiresAuth: true,
          engine: { makes: [{ references: 1 }], workflow: true, paid: true, ownServer: true },
        }),
        ko
          ? [
              "주소 https://a.test",
              "보내는 것: 설명, 고른 참고 파일, 저장한 워크플로, 연결한 계정의 키",
              "비용이 들 수 있어 만들 때마다 확인해요.",
              "내 서버로 등록해요.",
            ]
          : [
              "Address https://a.test",
              "Sent: Description, chosen reference files, saved workflow, connected account key",
              "You confirm each time because generation may cost money.",
              "This is registered as your own server.",
            ],
      );
    }
  } finally {
    setDisplayLanguage("ko");
  }
});
