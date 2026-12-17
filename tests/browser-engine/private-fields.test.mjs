import assert from "node:assert/strict";
import { browserTest } from "./fixture.mjs";

const shop = "https://shop.fixture.test/pay";
const card = "https://card.fixture.test/field";
const pages = (f, bodies) =>
  f.page.route("https://**/*", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: bodies[route.request().url()] ?? "",
    }),
  );
const run = (f, action, more = {}) =>
  f.service.handle({ ...f.req, args: { action, tabId: f.target, ...more } });

browserTest("a first look names private fields and where they are, never a value", async (f) => {
  await pages(f, {
    [shop]: `<form><label>이메일<input name=email></label>
      <label>비밀번호<input type=password name=pw></label>
      <div aria-label=code>${"<input maxlength=1>".repeat(6)}</div>
      <label>Card number<input autocomplete=cc-number id=card value=4111222233334444></label></form>`,
  });
  await f.page.goto(shop);
  const seen = await f.snapshot();
  assert.deepEqual(
    seen.privateFields.fields.map(({ kind, length }) => [kind, length ?? null]),
    [
      ["password", null],
      ["code", 6],
    ],
  );
  assert.equal(seen.privateFields.fields[0].selector, 'input[name="pw"]');
  assert.equal(await f.page.locator(seen.privateFields.fields[1].selector).count(), 6);
  assert.doesNotMatch(JSON.stringify(seen.privateFields), /4111/);
  const prepared = await run(f, "code_prepare", {
    ticket: "t",
    fields: seen.privateFields.fields.map(({ selector, length }) => ({ selector, length })),
    kind: "secret",
  });
  assert.equal(prepared.status, "ready");
});

browserTest("typing into a private field is refused with the way to ask for it", async (f) => {
  await pages(f, { [shop]: "<input id=name><input id=pw type=password>" });
  await f.page.goto(shop);
  const result = await f.execute(await f.snapshot(), [
    { op: "fill", selector: "#name", text: "kim" },
    { op: "fill", selector: "#pw", text: "guess" },
  ]);
  assert.equal(result.notExecuted, false);
  assert.equal(result.privateFields.fields[0].selector, "#pw");
  assert.match(result.recovery.next, /ask_secret/);
  assert.equal(await f.page.locator("#pw").inputValue(), "");
  assert.equal(await f.page.locator("#name").inputValue(), "kim");
});

const embedded = `<h1>Checkout</h1><iframe id=pay width=400 height=80 src="${card}"></iframe>`;
const inner = "<label>Card number<input autocomplete=cc-number id=number></label>";
const spec = { frame: "#pay", selector: "#number" };

browserTest("a field inside another site is filled after both addresses are shown", async (f) => {
  await pages(f, { [shop]: embedded, [card]: inner });
  await f.page.goto(shop);
  const seen = await f.snapshot();
  assert.deepEqual(
    seen.privateFields.fields.map(({ kind, frame, selector }) => ({ kind, frame, selector })),
    [{ kind: "card", ...spec }],
  );
  const ready = await run(f, "code_prepare", { ticket: "t", kind: "secret", fields: [spec] });
  assert.equal(ready.address, "https://shop.fixture.test");
  assert.deepEqual(ready.frames, ["https://card.fixture.test"]);
  const secret = "4111222233334444";
  const done = await run(f, "code_fill", { ticket: "t", values: [secret] });
  assert.equal(done.status, "filled");
  const field = f.page.frameLocator("#pay").locator("#number");
  assert.equal(await field.inputValue(), secret);
  assert.equal(await f.page.locator("h1").innerText(), "Checkout");
  const later = await f.snapshot();
  assert.equal(later.privateFields, undefined);
  assert.equal(f.service.codeTabs.has(f.target), true);
  assert.ok((await run(f, "screen")).image.data);
  assert.doesNotMatch(JSON.stringify([seen, ready, done, later]), new RegExp(secret));
  assert.equal((await run(f, "code_fill", { ticket: "t", values: [secret] })).status, "changed");
});

browserTest("an embedded field is left alone when cancelled, replaced or not secure", async (f) => {
  const other = "https://other.fixture.test/field";
  await pages(f, { [shop]: embedded, [card]: inner, [other]: inner });
  await f.page.goto(shop);
  await f.snapshot();
  const prepare = () => run(f, "code_prepare", { ticket: "t", kind: "secret", fields: [spec] });
  const fill = () => run(f, "code_fill", { ticket: "t", values: ["4111222233334444"] });
  const field = f.page.frameLocator("#pay").locator("#number");
  assert.equal((await prepare()).status, "ready");
  assert.equal((await run(f, "code_cancel", { ticket: "t" })).status, "cancelled");
  assert.equal((await fill()).status, "changed");
  assert.equal((await prepare()).status, "ready");
  await f.page.locator("#pay").evaluate((e, src) => {
    e.src = src;
    return new Promise((done) => e.addEventListener("load", done, { once: true }));
  }, other);
  assert.equal((await fill()).status, "changed");
  assert.equal(await field.inputValue(), "");
  assert.equal((await prepare()).status, "ready");
  await f.page.evaluate(() => history.pushState({}, "", "/elsewhere"));
  assert.equal((await fill()).status, "changed");
  assert.equal(await field.inputValue(), "");
  await f.page.locator("#pay").evaluate((e) => {
    e.removeAttribute("src");
    e.srcdoc = "<input id=number>";
    return new Promise((done) => e.addEventListener("load", done, { once: true }));
  });
  assert.equal((await prepare()).status, "iframe");
});
