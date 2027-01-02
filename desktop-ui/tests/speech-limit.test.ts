import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { type SpeechEvent, speechDriver } from "../src/lib/speech-input.ts";

const minutes = (count: number) => count * 60_000;

class Recognizer {
  static current: Recognizer;
  onresult?: (event: { results: { transcript: string }[][] }) => void;
  onend?: () => void;
  onstart?: () => void;
  lang = "";
  stops = 0;
  constructor() {
    Recognizer.current = this;
  }
  start() {
    this.onstart?.();
  }
  stop() {
    this.stops++;
  }
  abort() {}
  hear(...sentences: string[]) {
    this.onresult?.({ results: sentences.map((transcript) => [{ transcript }]) });
  }
}

async function phoneDictation(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { isSecureContext: true, SpeechRecognition: Recognizer },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const events: SpeechEvent[] = [];
  await speechDriver.start("phone", (event) => events.push(event));
  return { events, recognizer: Recognizer.current, tick: t.mock.timers.tick.bind(t.mock.timers) };
}

test("the phone keeps listening for five minutes and then hands over everything it heard", async (t) => {
  const { events, recognizer, tick } = await phoneDictation(t);
  recognizer.hear("first sentence");
  tick(minutes(5) - 1);
  assert.equal(recognizer.stops, 0);
  recognizer.hear("first sentence", "last sentence");
  assert.equal(events.at(-1)?.state, "listening");
  tick(1);
  assert.equal(recognizer.stops, 1);
  assert.equal(events.at(-1)?.state, "stopping");
  recognizer.onend?.();
  assert.deepEqual(events.at(-1), {
    id: "phone",
    state: "done",
    text: "first sentence last sentence",
    message: undefined,
  });
});

test("a browser that ends early still hands over what it heard", async (t) => {
  const { events, recognizer, tick } = await phoneDictation(t);
  recognizer.hear("short note");
  tick(minutes(1));
  recognizer.onend?.();
  assert.equal(events.at(-1)?.state, "done");
  assert.equal(events.at(-1)?.text, "short note");
  tick(minutes(10));
  assert.equal(recognizer.stops, 0);
});

for (const [language, locale] of [
  ["en", "en-US"],
  ["ko", "ko-KR"],
] as const) {
  test(`the phone listens in ${locale} when the display language is ${language}`, async (t) => {
    t.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(language);
    const { recognizer } = await phoneDictation(t);
    assert.equal(recognizer.lang, locale);
  });
}
