import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { worldOf } from "../../integrations/browser-engine/src/isolated-world.mjs";
import { browserTest } from "./fixture.mjs";

const url = "https://fixture.test/sign-in";
const secret = "7Q4X19";
const field = '<input autocomplete="one-time-code" aria-label="Login code">';
async function start(f, html = field) {
  await f.page.route("https://fixture.test/**", (r) =>
    r.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
  );
  await f.page.goto(url);
  await f.snapshot();
  return (action, more = {}) =>
    f.service.handle({
      ...f.req,
      args: {
        action,
        tabId: f.target,
        selector: "input",
        ticket: "fixture-card",
        length: 6,
        ...more,
      },
    });
}
browserTest(
  "login card fills split fields once, continues and never returns a value",
  async (f) => {
    const run = await start(
      f,
      `${field.replace("input", "input maxlength=1").repeat(6)}<script>document.addEventListener("input",()=>{const s=Array.from(document.querySelectorAll("input"),e=>e.value).join("");if(s==="${secret}")document.body.innerHTML="<main>Signed in</main>"})</script>`,
    );
    const bound = await run("code_prepare");
    assert.equal(bound.address, "https://fixture.test");
    const ui = await f.context.newPage();
    const now = 1_700_000_000_000;
    await ui.clock.setFixedTime(now);
    const { outputFiles } = await build({
      stdin: {
        resolveDir: resolve("desktop-ui/src"),
        loader: "tsx",
        contents: `
      import { createRoot } from "react-dom/client";
      import { LoginCodeCard } from "./components/chat-blocks/login-code";
      const root=createRoot(document.body.appendChild(document.createElement("div")));
      window.draw=code=>root.render(<LoginCodeCard approval={{id:"card",title:"Example (문자) 인증번호",kind:"loginCode",code}} onAnswer={async(allow,answers)=>{
        const status=await window.submitCode(allow,answers.loginCode);
        root.render(<output>{status}</output>);
      }}/>);
    `,
      },
      alias: { "@": resolve("desktop-ui/src") },
      loader: { ".css": "empty" },
      bundle: true,
      write: false,
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    let result;
    await ui.exposeFunction("submitCode", async (allow, code) => {
      assert.equal(allow, true);
      result = await run("code_fill", { code });
      return result.status;
    });
    await ui.addScriptTag({ content: outputFiles[0].text });
    await ui.evaluate((meta) => window.draw(meta), {
      address: bound.address,
      length: bound.length,
      expiresAt: now + 300000,
    });
    const input = ui.getByLabel("로그인 인증번호");
    await input.fill(secret);
    await input.press("Enter");
    await ui.getByText("filled").waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(result.status, "filled");
    assert.equal(await f.page.locator("main").innerText(), "Signed in");
    assert.doesNotMatch(JSON.stringify([result, await f.snapshot()]), new RegExp(secret));
    assert.equal((await run("code_fill", { code: secret })).status, "changed");
  },
);
browserTest(
  "login card rejects a changed page, a recycled field, changed labels and foreign sessions",
  async (f) => {
    const run = await start(f);
    await run("code_prepare");
    await f.page.evaluate(() =>
      document.querySelector("input").replaceWith(document.querySelector("input").cloneNode()),
    );
    assert.equal((await run("code_fill", { code: secret })).status, "changed");
    await run("code_prepare");
    await run("code_cancel");
    assert.equal((await run("code_fill", { code: secret })).status, "changed");
    await run("code_prepare");
    await f.page.evaluate(() => history.pushState({}, "", "/changed"));
    assert.equal((await run("code_fill", { code: secret })).status, "changed");
    assert.equal(await f.page.locator("input").inputValue(), "");
    for (const label of [
      "password",
      "card number",
      "recovery code",
      "송금 확인",
      "결제 인증번호",
    ]) {
      await f.page
        .locator("input")
        .evaluate((e, text) => e.setAttribute("aria-label", text), label);
      assert.equal((await run("code_prepare")).status, "ready");
    }
    await f.page.setContent(field);
    await run("code_prepare");
    const args = { action: "code_fill", ticket: "fixture-card", tabId: f.target, code: secret };
    await assert.rejects(f.service.handle({ ...f.req, readonly: true, args }), /Read-only/);
    await assert.rejects(f.service.handle({ ...f.req, sid: "other", args }), /conversation|tab/i);
    assert.equal(await f.page.locator("input").inputValue(), "");
  },
);
browserTest("login code remains masked on subsequent observation and capture", async (f) => {
  const run = await start(f);
  await run("code_prepare");
  const response = await run("code_fill", { code: secret });
  assert.equal(response.status, "filled");
  assert.equal(await f.page.locator("input").inputValue(), secret);
  assert.ok((await run("screen")).image.data);
  const observed = await f.snapshot();
  assert.doesNotMatch(JSON.stringify(observed), new RegExp(secret));
  assert.equal(
    await f.page.locator("input").evaluate((e) => getComputedStyle(e).webkitTextSecurity),
    "disc",
  );
  await assert.rejects(
    run("evaluate", {
      revision: observed.revision,
      script: "return document.querySelector('input').value",
    }),
  );
});

async function holdLongPageTimers(f) {
  const browser = await f.service.connection(f.endpoint);
  const world = worldOf(await f.service.pageFor(browser, f.target));
  await world.evaluate(() => {
    const start = globalThis.setTimeout;
    const held = [];
    globalThis.setTimeout = (fn, delay, ...args) => {
      if (delay < 1000) return start(fn, delay, ...args);
      return held.push(() => fn(...args));
    };
    globalThis.fireHeldTimers = () => {
      const due = held.splice(0);
      for (const fire of due) fire();
      return due.length;
    };
  });
  return () => world.evaluate(() => globalThis.fireHeldTimers());
}

const signIn = (body) => `<form onsubmit="event.preventDefault();window.sent=(window.sent||0)+1">
<label>Login code ${field}</label>${body}</form>`;
browserTest("the code is confirmed once on a page that waits for its button", async (f) => {
  const run = await start(
    f,
    `${signIn(
      '<button id="go" disabled>Verify</button><button type="button" onclick="window.resent=1">Resend code</button>',
    )}`,
  );
  await holdLongPageTimers(f);
  await run("code_prepare");
  assert.equal((await run("code_fill", { code: secret })).status, "filled");
  assert.equal(await f.page.evaluate(() => window.sent), undefined);
  await f.page.evaluate(() => {
    document.querySelector("#go").disabled = false;
  });
  await f.page.waitForFunction(() => window.sent === 1);
  assert.equal(await f.page.evaluate(() => window.resent), undefined);
});
browserTest("a refused code is wiped so the page can be read and asked again", async (f) => {
  const run = await start(f, signIn("<p id=state>Waiting</p><button>Verify</button>"));
  const fireLongTimers = await holdLongPageTimers(f);
  await run("code_prepare");
  await run("code_fill", { code: secret });
  await f.page.waitForFunction(() => window.sent === 1);
  assert.equal(await fireLongTimers(), 1);
  assert.equal(await f.page.evaluate(() => document.querySelector("input").value), "");
  assert.equal(await f.page.evaluate(() => window.sent), 1);
  assert.match(JSON.stringify(await f.snapshot()), /Verify/);
  assert.equal((await run("code_prepare")).status, "ready");
});
browserTest(
  "links to other sign-in ways and payment text allow input without approving payment",
  async (f) => {
    const run = await start(
      f,
      signIn('<a href="/r">Use a recovery code</a><button type="button">비밀번호 찾기</button>'),
    );
    assert.equal((await run("code_prepare")).status, "ready");
    await f.page.locator("form").evaluate((e) => e.append("결제 승인 번호"));
    assert.equal((await run("code_prepare")).status, "ready");
    await run("code_fill", { code: secret });
    assert.equal(await f.page.evaluate(() => window.sent), undefined);
  },
);

for (const [title, labels, values, button] of [
  ["password", ["비밀번호"], ["  a$&'?!-9 "], "Log in"],
  ["identity", ["주민번호 앞", "주민번호 뒤"], ["921725", "8139274"], "Continue"],
  ["payment", ["카드 번호", "만료일", "CVC"], ["4111222233334444", "09/39", "823"], "Pay"],
  ["transfer", ["계좌번호", "PIN"], ["872943927182", "4718"], "송금하기"],
])
  browserTest(`private ${title} fields leave the rest of the page usable`, async (f) => {
    const records = resolve(f.dir, "app-records");
    mkdirSync(records);
    f.req.publicationRoot = records;
    f.req.browserSkillsRoot = records;
    const controls = labels
      .map(
        (label, i) =>
          `<label>${label}<input id=f${i} type=${title === "password" ? "password" : "text"}></label>`,
      )
      .join("");
    const run = await start(
      f,
      `<form onsubmit="event.preventDefault();window.sent=true;document.body.textContent='Complete'">${controls}<p>Test checkout</p><input id=other><button id=go>${button}</button><p id=state></p></form><script>document.oninput=()=>document.querySelector("#state").textContent="Retry "+Array.from(document.querySelectorAll("input[id^=f]"),e=>e.value).join(" | ")</script>`,
    );
    const fields = labels.map((_, i) => ({ name: `Requested ${i}`, selector: `#f${i}` }));
    const ready = await run("code_prepare", { kind: "secret", fields });
    assert.deepEqual(
      ready.fields.map((x) => x.label),
      labels,
    );
    const result = await run("code_fill", { values });
    assert.equal(result.status, "filled");
    assert.equal(await f.page.evaluate(() => window.sent), undefined);
    for (const [i, v] of values.entries())
      assert.ok((await f.page.locator(`#f${i}`).inputValue()) === v);
    const snap = await f.snapshot();
    const read = await run("read", { steps: [{ op: "text", selector: "#state" }] });
    assert.equal(read.results[0].text, `Retry ${values.map(() => "[REDACTED]").join(" | ")}`);
    const inspect = await run("inspect", { selector: "#state" });
    const edited = await f.execute(snap, [{ op: "fill", selector: "#other", text: "OK" }]);
    assert.equal(await f.page.locator("#other").inputValue(), "OK");
    await assert.rejects(
      run("evaluate", { revision: edited.revision, script: "return 1" }),
      /protected/,
    );
    const output = [ready, result, snap, read, inspect, edited];
    const check = async (promise) => {
      try {
        return await promise;
      } catch (error) {
        output.push(error.message);
        throw error;
      }
    };
    const click = () => check(f.execute(edited, [{ op: "click", selector: "#go" }]));
    if (title === "payment" || title === "transfer") {
      await assert.rejects(click(), /publish/);
      assert.equal(await f.page.evaluate(() => window.sent), undefined);
      const fresh = await f.snapshot();
      await assert.rejects(
        check(
          f.service.handle({
            ...f.req,
            args: {
              action: "publish",
              revision: fresh.revision,
              selector: "#go",
              expectedText: ["Wrong checkout"],
            },
          }),
        ),
        /Not shown/,
      );
      assert.equal(await f.page.evaluate(() => window.sent), undefined);
      const reviewed = await f.snapshot();
      const approved = await check(
        f.service.handle({
          ...f.req,
          args: {
            action: "publish",
            revision: reviewed.revision,
            selector: "#go",
            expectedText: ["Test checkout"],
          },
        }),
      );
      output.push(fresh, reviewed, approved);
    } else output.push(await click());
    assert.equal(await f.page.locator("body").innerText(), "Complete");
    output.push(await f.snapshot());
    assert.equal(f.service.codeTabs.has(f.target), false);
    const log = JSON.stringify(output, (key, v) =>
      [
        "revision",
        "targetId",
        "selectedTabId",
        "metrics",
        "ticket",
        "browserContextId",
        "urlId",
        "attemptId",
      ].includes(key) || typeof v === "number"
        ? undefined
        : v,
    );
    for (const value of values) {
      assert.ok(!log.includes(value.trim()));
      assert.ok(!log.includes(`Retry ${value.trim()}`));
    }
    for (const file of readdirSync(records, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const data = readFileSync(resolve(file.parentPath, file.name), "utf8");
      for (const value of values) assert.ok(!data.includes(JSON.stringify(value)));
    }
  });

browserTest(
  "an answered verification input allows ordinary actions without bypassing a new challenge",
  async (f) => {
    const run = await start(
      f,
      `${field}<input id=other><button id=more type=button onclick="window.clicked=true">Details</button>`,
    );
    const startPage = await f.snapshot();
    assert.equal(startPage.userAttention.kind, "verification_code");
    await run("code_prepare", { selector: 'input[autocomplete="one-time-code"]' });
    await run("code_fill", { values: [secret] });
    const next = await f.snapshot();
    assert.ok(!next.userAttention);
    await f.execute(next, [
      { op: "fill", selector: "#other", text: "OK" },
      { op: "click", selector: "#more" },
    ]);
    assert.equal(await f.page.evaluate(() => window.clicked), true);
    await f.page.evaluate(() => document.body.append(document.querySelector("input").cloneNode()));
    assert.equal((await f.snapshot()).userAttention.kind, "verification_code");
  },
);

browserTest("split private inputs are obscured until navigation", async (f) => {
  const run = await start(
    f,
    `<form>${field.replace("input", "input maxlength=1").repeat(6)}</form>`,
  );
  await run("code_prepare", { kind: "secret" });
  await run("code_fill", { values: [secret] });
  const inputs = f.page.locator("input");
  assert.deepEqual(
    await inputs.evaluateAll((nodes) => nodes.map((e) => getComputedStyle(e).webkitTextSecurity)),
    Array(6).fill("disc"),
  );
  const observed = await f.snapshot();
  assert.doesNotMatch(JSON.stringify(observed), new RegExp(secret));
  await f.page.goto("https://fixture.test/next");
  await f.snapshot();
  assert.equal(f.service.codeTabs.has(f.target), false);
});

browserTest(
  "a changed label invalidates the entire card and an iframe needs manual entry",
  async (f) => {
    const run = await start(
      f,
      "<label>A<input id=a></label><label>B<input id=b></label><iframe></iframe>",
    );
    const fields = [{ selector: "#a" }, { selector: "#b" }];
    assert.equal((await run("code_prepare", { kind: "secret", fields })).status, "ready");
    await f.page.locator("#b").evaluate((e) => e.setAttribute("aria-label", "Other"));
    assert.equal((await run("code_fill", { values: ["one", "two"] })).status, "changed");
    assert.equal(await f.page.locator("#a").inputValue(), "");
    assert.equal((await run("code_prepare", { selector: "#missing" })).status, "iframe");
  },
);

for (const label of ["Next", "제출"])
  browserTest(`a code step with the button "${label}" goes through`, async (f) => {
    const run = await start(f, signIn(`<button>${label}</button>`));
    await run("code_prepare");
    await run("code_fill", { code: secret });
    await f.page.waitForFunction(() => window.sent === 1);
  });
browserTest("a code stays for the agent when the button is not recognised", async (f) => {
  const run = await start(f, signIn("<button>Enter workspace</button>"));
  await run("code_prepare");
  await run("code_fill", { code: secret });
  await f.page.waitForTimeout(3500);
  assert.equal(await f.page.locator("input").inputValue(), secret);
  const snap = await f.snapshot();
  assert.doesNotMatch(JSON.stringify(snap), new RegExp(secret));
  await f.execute(snap, [{ op: "click", selector: "form button" }]);
  assert.equal(await f.page.evaluate(() => window.sent), 1);
});
browserTest("a short private value never breaks the references of other controls", async (f) => {
  const buttons = Array.from({ length: 14 }, (_, i) => `<button id="b${i}">Item ${i}</button>`);
  const run = await start(f, `<label>Year<input id=year></label>${buttons.join("")}`);
  await run("code_prepare", { kind: "secret", selector: "#year" });
  await run("code_fill", { values: ["1"] });
  const snap = await f.snapshot();
  const refs = snap.page.controls.map((c) => c.selector);
  assert.equal(refs.filter((ref) => ref.includes("REDACTED")).length, 0);
});
