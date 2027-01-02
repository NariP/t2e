import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../support/ui.mjs";

async function render(t, component, invoke, setup = "", language = undefined) {
  const view = await renderComponent(t, { component, invoke, setup, language });
  return view.doc.defaultView;
}

test("system status runs once per click burst, retries after a failure and closes mid-request", async (t) => {
  const calls = [];
  const w = await render(
    t,
    '<LocalConnector service="system" org="fixture" />',
    async (command) => {
      assert.equal(command, "system_status");
      const call = Promise.withResolvers();
      calls.push(call);
      return call.promise;
    },
    'import { LocalConnector } from "./components/local-connector";',
  );
  const button = w.document.querySelector("button");
  await w.flush(async () => {
    button.click();
    button.click();
  });
  assert.equal(calls.length, 1);
  assert.equal(button.disabled, true);
  await w.flush(async () => calls[0].reject(new Error("읽기에 실패했어요.")));
  assert.ok(w.document.querySelector('[role="alert"]')?.closest(".error-line"));
  await w.flush(async () => button.click());
  await w.flush(async () => calls[1].resolve({ batteryPercent: 76 }));
  assert.match(w.document.body.textContent, /76%/);
  assert.ok(!w.document.querySelector('[role="alert"]'));
  await w.flush(async () => button.click());
  await w.closePanel();
  await w.flush(async () => calls[2].reject(new Error("closed")));
  assert.equal(w.document.body.textContent, "");
});

test("closing a panel prevents late error feedback and stale execution", async (t) => {
  const w = await render(
    t,
    "<Panel />",
    undefined,
    `
    import { useAction } from "./lib/use-action";
    function Panel(){
      const {run} = useAction("");
      return <button onClick={() => {
        window.start = () => run(() => new Promise((_, reject) => {
          window.reject = reject;
        }), () => {
          window.reported = true;
          return "failed";
        });
        window.pending = window.start();
      }}>Run</button>;
    }
  `,
  );
  await w.flush(async () => w.document.querySelector("button").click());
  const reject = w.reject;
  await w.closePanel();
  reject(new Error("closed"));
  await w.pending;
  void w.start();
  assert.equal(w.reported, undefined);
  assert.equal(w.reject, reject);
});

test("deployment confirmation preserves cancel order, expiry and locking", async (t) => {
  const w = await render(
    t,
    "<Panel/>",
    undefined,
    `
 import { textFor } from "./lib/translation";
 import { DeploymentConfirmation } from "./components/deployment-confirmation";
 import { DialogTitle,DialogDescription } from "./components/ui/dialog";
 import {useState} from "react";
 const NOW = Date.UTC(2026, 0, 5);
 Date.now = () => NOW;
 function Panel() {
   const [busy,setBusy]=useState(false);
   const [expiresAt,setExpiry]=useState(NOW+61000);
   return <DeploymentConfirmation expiresAt={expiresAt} busy={busy} disabled={false}
    confirmLabel="승인" countdown={(time)=>textFor("ko")("{time} to confirm · Processed once","{time} 안에 확인 · 한 번만 처리",{time})} onCancel={()=>setExpiry(0)}
    onConfirm={()=>setBusy(true)}>
     <DialogTitle>확인</DialogTitle><DialogDescription>대상</DialogDescription>
     <button onClick={()=>setExpiry(NOW-2000)}>만료</button>
     <button onClick={()=>setExpiry(NOW+61000)}>갱신</button>
   </DeploymentConfirmation>;
 }
 `,
  );
  const buttons = () => Array.from(w.document.querySelectorAll('[role="dialog"] button'));
  const click = (label) =>
    w.flush(async () =>
      buttons()
        .find((b) => b.textContent === label)
        .click(),
    );
  assert.match(w.document.body.textContent, /1:01 안에 확인/);
  assert.deepEqual(
    buttons()
      .slice(2, 4)
      .map((b) => b.textContent),
    ["취소", "승인"],
  );
  await click("만료");
  assert.equal(buttons()[3].disabled, true);
  assert.match(w.document.body.textContent, /확인 시간이 지났어요/);
  await click("갱신");
  await click("승인");
  assert.equal(buttons()[2].disabled, true);
  assert.equal(buttons()[3].disabled, true);
  await w.closePanel();
});

test("a failed deployment closes once, refreshes and never reports into a different scope", async (t) => {
  const w = await render(
    t,
    "<div/>",
    undefined,
    `
 import {commitDeployment} from "./components/deployment-confirmation";
 window.submit=commitDeployment;
 `,
    "en",
  );
  const events = [];
  const options = {
    lock: { current: false },
    version: { current: 1 },
    work: async () => {
      throw new Error("실행하지 못했어요.");
    },
    close: () => events.push("closed"),
    report: (text) => events.push(text),
    complete: () => assert.fail("unexpected success"),
    failure: "실행하지 못했어요.",
    setWorking: (busy) => events.push(busy),
    reload: async (failed) => events.push(failed ? "reload" : "success"),
  };
  await Promise.all([w.submit(options), w.submit(options)]);
  assert.deepEqual(events, [
    true,
    "",
    "closed",
    "reload",
    "실행하지 못했어요. 잠시 후 다시 시도해 주세요.",
    false,
  ]);
  events.length = 0;
  const pending = w.submit(options);
  options.version.current++;
  await pending;
  assert.deepEqual(events, [true, ""]);
  assert.equal(options.lock.current, false);
  await w.closePanel();
});

test("copy reports success only after writing, and handles unavailable clipboard access", async (t) => {
  const w = await render(
    t,
    '<CopyButton text="fixture" onCopied={()=>window.copied=true} onFailure={()=>window.failed=true}>복사</CopyButton>',
    undefined,
    'import {CopyButton} from "./components/copy-button";',
  );
  const click = () => w.flush(async () => w.document.querySelector("button").click());
  await click();
  assert.equal(w.failed, true);
  assert.equal(w.copied, undefined);
  const written = [];
  Object.defineProperty(w.navigator, "clipboard", {
    value: { writeText: async (value) => written.push(value) },
  });
  await click();
  assert.deepEqual(written, ["fixture"]);
  assert.equal(w.copied, true);
  await w.closePanel();
});

test("audio and video share playback controls, only the lightbox autoplays", async (t) => {
  const w = await render(
    t,
    `<><MediaContent item={{kind:"video",id:"clip"}} src="clip" setError={()=>{}} />
 <MediaContent item={{kind:"audio",id:"sound"}} src="sound" setError={()=>{}} autoPlay /></>`,
    undefined,
    'import {MediaContent} from "./components/media-content";',
  );
  const video = w.document.querySelector("video");
  assert.ok(video.controls && video.playsInline && !video.autoplay);
  const audio = w.document.querySelector("audio");
  assert.ok(audio.controls && audio.autoplay);
  await w.closePanel();
});
