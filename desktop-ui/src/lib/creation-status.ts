import lists from "./recognition.json" with { type: "json" };

const phrases = lists.creation_status;
const requests = [
  ...phrases.ko.map((phrase) => new RegExp(`^${phrase.replaceAll(" ", "\\s*")}[.!?]?$`, "u")),
  ...phrases.en.map((phrase) => new RegExp(`^${phrase.replaceAll(" ", "\\s+")}[.!?]?$`, "iu")),
];

const keyboardApostrophes = /[\u2018\u2019]/gu;

export function asksForCreationStatus(text: string) {
  const typed = text.trim().replace(keyboardApostrophes, "'");
  return requests.some((pattern) => pattern.test(typed));
}
