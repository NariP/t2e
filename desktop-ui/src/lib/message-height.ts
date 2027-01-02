import type { Session } from "./workspace";

type Message = Session["messages"][number];
const LINE = 26.25;
const CODE_LINE = 21;
const TABLE_ROW = 72;
const PARAGRAPH_GAP = 13;
const ATTACHMENT = 120;
const WIDE = 13;
const NARROW = 7.5;
const MAX_TEXT_WIDTH = 720;
const ANSWER_FRAME = 118;
const REQUEST_FRAME = 52;
const REQUEST_SHARE = 0.85;
const cache = new WeakMap<Message, { width: number; height: number }>();

const isWide = (code: number) => code >= 0x1100;
function textWidth(line: string) {
  let wide = 0;
  for (let i = 0; i < line.length; i++) if (isWide(line.charCodeAt(i))) wide++;
  return wide * WIDE + (line.length - wide) * NARROW;
}

function textHeight(text: string, width: number) {
  let height = 0;
  let inCode = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      inCode = !inCode;
      height += CODE_LINE;
    } else if (inCode) height += CODE_LINE;
    else if (!line.trim()) height += PARAGRAPH_GAP;
    else if (/^\|[\s:|-]+\|$/.test(line)) continue;
    else if (line.startsWith("|")) height += TABLE_ROW;
    else height += Math.ceil(textWidth(line) / width) * LINE;
  }
  return height;
}

export function estimateMessageHeight(message: Message, paneWidth: number) {
  const known = cache.get(message);
  if (known?.width === paneWidth) return known.height;
  const isRequest = message.role === "user";
  const width =
    Math.max(120, Math.min(paneWidth, MAX_TEXT_WIDTH)) * (isRequest ? REQUEST_SHARE : 1);
  const height = Math.round(
    (isRequest ? REQUEST_FRAME : ANSWER_FRAME) +
      Math.max(LINE, textHeight(message.text, width)) +
      (message.attachments?.length ? ATTACHMENT : 0),
  );
  cache.set(message, { width: paneWidth, height });
  return height;
}

const OTHER_ROW = 180;
export function estimateRowHeight(row: object | undefined, pane: { clientWidth: number } | null) {
  return row && "message" in row
    ? estimateMessageHeight(row.message as Message, pane?.clientWidth ?? 0)
    : OTHER_ROW;
}
