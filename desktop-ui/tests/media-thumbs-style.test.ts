import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const css = (name: string) => readFileSync(resolve(import.meta.dirname, "../src", name), "utf8");
const thumbs = css("components/media-thumbs.css").replace(/@media[\s\S]*$/, "");
const page = [css("message-content.css"), css("components/remote.css")];

test("thumbnails keep their own size inside a message, whichever stylesheet loads last", () => {
  for (const sheets of [
    [thumbs, ...page],
    [...page, thumbs],
  ]) {
    const { window } = new JSDOM(`<style>${sheets.join("\n")}</style>
      <div class="remote-transcript"><div class="remote-message"><div class="markdown">
      <button class="media-thumb"><span class="media-thumb-frame"><video></video></span></button>
      <button class="media-thumb"><span class="media-thumb-frame"><img alt=""></span></button>
      </div></div></div>`);
    for (const name of ["video", "img"]) {
      const media = window.document.querySelector(name);
      assert.ok(media);
      const style = window.getComputedStyle(media);
      assert.deepEqual([name, style.height, style.maxWidth], [name, "100%", "280px"]);
    }
  }
});
