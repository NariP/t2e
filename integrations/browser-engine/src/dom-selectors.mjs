import { EMPTY } from "./shared-page.mjs";
export const MAX_SELECTOR_CHARS = 16_384;
export const validSelector = (value) =>
  typeof value === "string" && value.length >= 1 && value.length <= MAX_SELECTOR_CHARS;
export const SELECTOR_PATH = EMPTY.selector;
