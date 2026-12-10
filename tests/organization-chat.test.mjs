import assert from "node:assert/strict";
import test from "node:test";
import { organizationCommand } from "../desktop-ui/src/features/organizations/chat.ts";
import { emptyDirectory } from "../desktop-ui/src/features/organizations/policy.ts";

test("create, rename, change color, select and list through the same settings", () => {
  const create = organizationCommand(emptyDirectory(), "스튜디오 조직 만들어줘", "new");
  const rename = organizationCommand(create.state, "rename organization 스튜디오 to Atlas");
  const color = organizationCommand(rename.state, "set organization Atlas color #123abc");
  const select = organizationCommand(color.state, "switch to Atlas");
  assert.deepEqual(select.state.organizations[1], { id: "new", name: "Atlas", color: "#123abc" });
  assert.equal(select.state.current, "new");
  assert.match(organizationCommand(select.state, "조직 목록").text, /Atlas/);
  assert.equal(organizationCommand(select.state, "unrelated request"), null);
});

test("AC-32 creates and selects a Git author inside current organization, later chat observes same default", () => {
  let d = emptyDirectory();
  assert.throws(
    () => organizationCommand(d, "add Git author Alex <alex@example.test>"),
    /organization/i,
  );
  d = organizationCommand(d, "create organization Studio", "studio").state;
  d = organizationCommand(d, "switch to Studio").state;
  d = organizationCommand(d, "add Git author Alex <alex@example.test>", "author").state;
  d = organizationCommand(d, "set default Git author Alex").state;
  assert.equal(organizationCommand(d, "show default Git author").text, "Alex <alex@example.test>");
  assert.equal(organizationCommand(d, "기본 Git 작성자 보여줘").text, "Alex <alex@example.test>");
});
