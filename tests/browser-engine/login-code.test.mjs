import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";
import { browserTest } from "./fixture.mjs";

const url = "https://fixture.test/sign-in";
const secret = "7Q4X19";
const field = '<input autocomplete="one-time-code" aria-label="Login code">';
async function start(f, html = field) {
  await f.page.route("https://fixture.test/**", (r) =>
    r.fulfill({ contentType: "text/html", body: html }),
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
    const { outputFiles } = await build({
      stdin: {
        resolveDir: resolve("desktop-ui/src"),
        loader: "tsx",
        contents: `
      import { createRoot } from "react-dom/client";
      import { LoginCodeCard, LoginCodeStatus } from "./components/chat-blocks/login-code";
      const root=createRoot(document.body.appendChild(document.createElement("div")));
      window.draw=code=>root.render(<LoginCodeCard approval={{id:"card",title:"Example (문자) 인증번호",kind:"loginCode",code}} onAnswer={async(allow,answers)=>{
        const status=await window.submitCode(allow,answers.loginCode);
        root.render(<LoginCodeStatus status={status}/>);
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
      expiresAt: Date.now() + 300000,
    });
    const input = ui.getByLabel("로그인 인증번호");
    await input.fill(secret);
    await input.press("Enter");
    await ui.getByText("입력됨").waitFor({ timeout: 5000 });
    assert.equal(await input.count(), 0);
    assert.equal(result.status, "filled");
    assert.equal(await f.page.locator("main").innerText(), "Signed in");
    assert.doesNotMatch(JSON.stringify([result, await f.snapshot()]), new RegExp(secret));
    assert.equal((await run("code_fill", { code: secret })).status, "changed");
  },
);
browserTest(
  "login card rejects a changed page, a recycled field, forbidden prompts and foreign sessions",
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
      assert.equal((await run("code_prepare")).status, "changed");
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
  await assert.rejects(run("screen"), /protected/);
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

const signIn = (body) => `<form onsubmit="event.preventDefault();window.sent=(window.sent||0)+1">
<label>Login code ${field}</label>${body}</form>`;
browserTest("the code is confirmed once on a page that waits for its button", async (f) => {
  const run = await start(
    f,
    `${signIn(
      '<button id="go" disabled>Verify</button><button type="button" onclick="window.resent=1">Resend code</button>',
    )}<script>document.querySelector("input").addEventListener("input",()=>setTimeout(()=>{document.querySelector("#go").disabled=false},400))</script>`,
  );
  await run("code_prepare");
  assert.equal((await run("code_fill", { code: secret })).status, "filled");
  await f.page.waitForFunction(() => window.sent === 1, null, { timeout: 5000 });
  assert.equal(await f.page.evaluate(() => window.resent), undefined);
});
browserTest("a refused code is wiped so the page can be read and asked again", async (f) => {
  const run = await start(f, signIn("<p id=state>Waiting</p><button>Verify</button>"));
  await run("code_prepare");
  await run("code_fill", { code: secret });
  await f.page.waitForFunction(() => document.querySelector("input").value === "", null, {
    timeout: 15000,
  });
  assert.equal(await f.page.evaluate(() => window.sent), 1);
  assert.match(JSON.stringify(await f.snapshot()), /Verify/);
  assert.equal((await run("code_prepare")).status, "ready");
});
browserTest("links to other sign-in ways do not block the card, payment text does", async (f) => {
  const run = await start(
    f,
    signIn('<a href="/r">Use a recovery code</a><button type="button">비밀번호 찾기</button>'),
  );
  assert.equal((await run("code_prepare")).status, "ready");
  await f.page.locator("form").evaluate((e) => e.append("결제 승인 번호"));
  assert.equal((await run("code_prepare")).status, "changed");
});
