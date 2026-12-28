import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi, mountDesktop } from "../../tests/support/ui.mjs";

test("a mounted screen follows pack changes even when the base stays English", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
      import {applyProfileLanguage} from "./lib/profile-language";
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import {useText} from "./features/organizations/language";
      import {displayLanguage,setDisplayLanguage} from "./lib/error-text";
      import {currentText,textFor,textError} from "./lib/translation";
      function Screen(){
        const t = useText();
        return <div>{[t("Save","저장"),t("Close","닫기"),t("{n} files","파일 {n}개",{n:2}),t("{n} results","결과 {n}개",{n:2}),currentText()("Save","저장"),textFor("en")("Save","저장"),textError(t=>t("Save","저장")).message].join("|")}</div>
      }
      const root=createRoot(document.getElementById("root"));
      flushSync(()=>root.render(<Screen/>));
      window.apply = applyProfileLanguage;
      window.change = (lang,pack) => {
        flushSync(()=>setDisplayLanguage(lang,pack));
        return displayLanguage();
      };
    `,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  let reads = 0;
  const view = mountDesktop(bundle.outputFiles[0].text, {
    invoke: async (name: string) => {
      assert.equal(name, "read_language_pack");
      reads++;
      return reads === 1 ? pack : null;
    },
  });
  t.after(() => view.close());
  const { change, apply } = view.doc.defaultView as unknown as {
    apply: (choice: { language: string; languagePack?: string }) => Promise<void>;
    change: (lang: string, pack?: unknown) => string;
  };
  const screen = () => view.doc.body.textContent;
  const english = "Save|Close|2 files|2 results|Save|Save|Save";
  change("ko");
  assert.equal(screen(), "저장|닫기|파일 2개|결과 2개|저장|Save|저장");
  change("en");
  assert.equal(screen(), english);
  const pack = {
    code: "ja",
    name: "日本語",
    entries: { Save: "保存", "{n} files": "{other}件", "{n} results": "{n}件" },
  };
  assert.equal(change("en", pack), "en");
  assert.equal(screen(), "保存|Close|2 files|2件|保存|保存|保存");
  change("en", { ...pack, entries: { Save: "記録" } });
  assert.equal(screen(), "記録|Close|2 files|2 results|記録|記録|記録");
  change("en");
  assert.equal(screen(), english);
  await apply({ language: "en", languagePack: "ja" });
  assert.equal(screen(), "保存|Close|2 files|2件|保存|保存|保存");
  await apply({ language: "en", languagePack: "ja" });
  assert.equal(reads, 1);
  change("ko");
  await apply({ language: "en", languagePack: "ja" });
  assert.equal(screen(), "Save|Close|2 files|2 results|Save|Save|Save");
  assert.equal(reads, 2);
});
