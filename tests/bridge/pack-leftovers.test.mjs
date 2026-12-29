import assert from "node:assert/strict";
import test from "node:test";
import catalog from "../../desktop-ui/src/lib/translation-catalog.generated.json" with {
  type: "json",
};
test("Start cross-review · {count} file", () =>
  assert.ok(Object.hasOwn(catalog.core, "Start cross-review · {count} file")));
test("Start cross-review · {count} files", () =>
  assert.ok(Object.hasOwn(catalog.core, "Start cross-review · {count} files")));
test("Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} file · {kb}KB\n{list}", () =>
  assert.ok(
    Object.hasOwn(
      catalog.core,
      "Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} file · {kb}KB\n{list}",
    ),
  ));
test("Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} files · {kb}KB\n{list}", () =>
  assert.ok(
    Object.hasOwn(
      catalog.core,
      "Copies the {name} skill from {source} to {target}. The original stays as it is.\n{count} files · {kb}KB\n{list}",
    ),
  ));
test("\nCurrent files: {names} · {count} item · {bytes} B", () =>
  assert.ok(Object.hasOwn(catalog.core, "\nCurrent files: {names} · {count} item · {bytes} B")));
test("\nCurrent files: {names} · {count} items · {bytes} B", () =>
  assert.ok(Object.hasOwn(catalog.core, "\nCurrent files: {names} · {count} items · {bytes} B")));
test("Stopped after {minutes} minute.", () =>
  assert.ok(Object.hasOwn(catalog.core, "Stopped after {minutes} minute.")));
test("Stopped after {minutes} minutes.", () =>
  assert.ok(Object.hasOwn(catalog.core, "Stopped after {minutes} minutes.")));
