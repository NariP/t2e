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

test("an approval stored with the legacy 분류 line keeps its classification and other approvals stay as they are", () => {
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
